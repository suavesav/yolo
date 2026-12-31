import Photos
import UIKit
import WebKit

final class PhotoSchemeHandler: NSObject, WKURLSchemeHandler {
    private var requests: [ObjectIdentifier: JPEGRequest] = [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url
        let key = ObjectIdentifier(task)
        let request = JPEGRequest()
        requests[key] = request
        let caller = Grants.caller(webView)
        Task { @MainActor [weak self] in
            var granted = await caller.allows("photos")
            if granted { granted = await caller.ask(.photos) == .allowed }
            guard let self, self.requests[key] === request else { return }
            guard granted else {
                self.requests.removeValue(forKey: key)
                self.respond(task, url: url, status: 403, data: nil)
                return
            }
            guard let url,
                  let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  comps.host == "asset",
                  let id = String(comps.percentEncodedPath.dropFirst()).removingPercentEncoding,
                  !id.isEmpty,
                  let asset = PHAsset.byIDs([id]).firstObject
            else {
                self.requests.removeValue(forKey: key)
                self.respond(task, url: url, status: 404, data: nil)
                return
            }
            let w = Int(comps.queryItems?.first(where: { $0.name == "w" })?.value ?? "") ?? 800
            request.start(asset: asset, w: w) { [weak self] data in
                guard let self, self.requests.removeValue(forKey: key) != nil else { return }
                self.respond(task, url: url, status: data == nil ? 500 : 200, data: data)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        requests.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private func respond(_ task: WKURLSchemeTask, url: URL?, status: Int, data: Data?) {
        #if YOLO_UITEST
        if status != 200 { ShellLog.scheme("photo", status: status, url: nil) }
        #endif
        let body = data ?? Data()
        var headers = ["Content-Length": "\(body.count)"]
        if status == 200 {
            headers["Content-Type"] = "image/jpeg"
            headers["Cache-Control"] = "max-age=3600"
        }
        let response = HTTPURLResponse(url: url ?? URL(string: "photo://asset/")!, statusCode: status,
                                       httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        if !body.isEmpty { task.didReceive(body) }
        task.didFinish()
    }

    static func requestJPEG(id: String, w: Int, completion: @escaping (Data?) -> Void) {
        guard let asset = PHAsset.byIDs([id]).firstObject else {
            DispatchQueue.main.async { completion(nil) }
            return
        }
        JPEGRequest().start(asset: asset, w: w, completion: completion)
    }
}

final class JPEGRequest {
    private var current: PHImageRequestID = PHInvalidImageRequestID
    private var cancelled = false

    func start(asset: PHAsset, w: Int, completion: @escaping (Data?) -> Void) {
        let side = CGFloat(min(max(w, 64), 2048))
        request(asset: asset, side: side, fast: w <= 300, completion: completion)
    }

    func cancel() {
        cancelled = true
        if current != PHInvalidImageRequestID { PHImageManager.default().cancelImageRequest(current) }
    }

    private func request(asset: PHAsset, side: CGFloat, fast: Bool, completion: @escaping (Data?) -> Void) {
        let options = PHImageRequestOptions()
        options.deliveryMode = fast ? .fastFormat : .highQualityFormat
        options.resizeMode = .fast
        options.isNetworkAccessAllowed = !fast
        options.isSynchronous = false
        current = PHImageManager.default().requestImage(
            for: asset, targetSize: CGSize(width: side, height: side),
            contentMode: .aspectFit, options: options
        ) { image, info in
            let wasCancelled = (info?[PHImageCancelledKey] as? Bool) ?? false
            let data = wasCancelled ? nil : image?.jpegData(compressionQuality: 0.8)
            DispatchQueue.main.async {
                self.current = PHInvalidImageRequestID
                if data == nil && fast && !wasCancelled && !self.cancelled {
                    self.request(asset: asset, side: side, fast: false, completion: completion)
                } else {
                    completion(data)
                }
            }
        }
    }
}
