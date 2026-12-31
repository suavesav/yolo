import AVKit
import Photos
import PhotosUI
import UIKit

@MainActor
enum PhotoPlayer {
    static func play(_ asset: PHAsset) async throws {
        let isLive = asset.mediaSubtypes.contains(.photoLive)
        guard asset.mediaType == .video || isLive else { throw BridgeError("not playable") }
        guard let first = ShellViewController.freeHost() else { throw BridgeError("photos: busy") }

        let controller: UIViewController & DismissNotifying
        let host: UIViewController
        if asset.mediaType == .video {
            let item = await playerItem(asset)
            guard let item else { throw BridgeError("photos: no video") }
            guard let again = ShellViewController.freeHost() else { throw BridgeError("photos: busy") }
            host = again
            let pvc = NotifyingPlayerController()
            pvc.allowsPictureInPicturePlayback = false
            pvc.player = AVPlayer(playerItem: item)
            controller = pvc
        } else {
            host = first
            controller = LivePhotoController(asset: asset)
        }
        controller.modalPresentationStyle = .fullScreen

        let isVideo = asset.mediaType == .video
        if isVideo {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.playback, mode: .moviePlayback)
            try? session.setActive(true)
        }
        defer {
            if isVideo { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        }

        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            var resumed = false
            func finish(_ error: Error?) {
                if resumed { return }
                resumed = true
                if let error { cont.resume(throwing: error) } else { cont.resume() }
            }
            controller.onDismiss = { finish(nil) }
            host.present(controller, animated: true) {
                (controller as? NotifyingPlayerController)?.player?.play()
            }
            if host.presentedViewController !== controller {
                controller.onDismiss = nil
                finish(BridgeError("photos: busy"))
            }
        }
    }

    private static func playerItem(_ asset: PHAsset) async -> AVPlayerItem? {
        let options = PHVideoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .automatic
        return await withCheckedContinuation { cont in
            PHImageManager.default().requestPlayerItem(forVideo: asset, options: options) { item, _ in
                cont.resume(returning: item)
            }
        }
    }
}

@MainActor
protocol DismissNotifying: AnyObject {
    var onDismiss: (() -> Void)? { get set }
}

final class NotifyingPlayerController: AVPlayerViewController, DismissNotifying {
    var onDismiss: (() -> Void)?

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard isBeingDismissed || presentingViewController == nil else { return }
        player?.pause()
        let done = onDismiss
        onDismiss = nil
        done?()
    }
}

final class LivePhotoController: UIViewController, DismissNotifying {
    var onDismiss: (() -> Void)?
    private let asset: PHAsset
    private let liveView = PHLivePhotoView()
    private var requestID: PHImageRequestID?
    private var started = false

    init(asset: PHAsset) {
        self.asset = asset
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var prefersStatusBarHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        liveView.contentMode = .scaleAspectFit
        liveView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(liveView)

        var config = UIButton.Configuration.plain()
        config.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold))
        config.baseForegroundColor = .white
        let close = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        close.accessibilityLabel = "Close"
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)

        NSLayoutConstraint.activate([
            liveView.topAnchor.constraint(equalTo: view.topAnchor),
            liveView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            liveView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            liveView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            close.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            close.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            close.widthAnchor.constraint(equalToConstant: 44),
            close.heightAnchor.constraint(equalToConstant: 44),
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(replay))
        view.addGestureRecognizer(tap)
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(close(_:)))
        swipe.direction = .down
        view.addGestureRecognizer(swipe)

        let screen = view.window?.windowScene?.screen ?? ShellViewController.shared?.view.window?.windowScene?.screen
        let scale = screen?.scale ?? 3
        let bounds = screen?.bounds.size ?? CGSize(width: 430, height: 932)
        let target = CGSize(width: bounds.width * scale, height: bounds.height * scale)
        let options = PHLivePhotoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        requestID = PHImageManager.default().requestLivePhoto(
            for: asset, targetSize: target, contentMode: .aspectFit, options: options
        ) { [weak self] live, info in
            let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
            DispatchQueue.main.async {
                guard let self, let live else { return }
                self.liveView.livePhoto = live
                if !degraded && !self.started {
                    self.started = true
                    self.liveView.startPlayback(with: .full)
                }
            }
        }
    }

    @objc private func replay() {
        guard liveView.livePhoto != nil else { return }
        liveView.stopPlayback()
        liveView.startPlayback(with: .full)
    }

    @objc private func close(_ g: UIGestureRecognizer) {
        dismiss(animated: true)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard isBeingDismissed || presentingViewController == nil else { return }
        if let requestID { PHImageManager.default().cancelImageRequest(requestID) }
        liveView.stopPlayback()
        let done = onDismiss
        onDismiss = nil
        done?()
    }
}
