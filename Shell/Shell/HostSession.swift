import Foundation

final class HostSession: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let sync = HostSession(timeout: 6)
    static let api = HostSession(timeout: 600, total: 600)

    static let replyLimit = 16 * 1024 * 1024
    static let smallReply = 64 * 1024

    private final class Job {
        let limit: Int
        let done: CheckedContinuation<(Data, HTTPURLResponse), Error>
        var data = Data()
        var tooBig = false

        init(limit: Int, done: CheckedContinuation<(Data, HTTPURLResponse), Error>) {
            self.limit = limit
            self.done = done
        }
    }

    private let lock = NSLock()
    private var jobs: [Int: Job] = [:]
    private var session: URLSession!

    private init(timeout: TimeInterval, total: TimeInterval? = nil) {
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        if let total { config.timeoutIntervalForResource = total }
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    static func message(_ error: Error) -> String {
        (error as? BridgeError)?.message ?? "server unreachable: \(ErrorPage.describe(error))"
    }

    func data(for request: URLRequest, limit: Int = HostSession.smallReply) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, Settings.isSecure(url) else { throw BridgeError(MacKey.refusal) }
        let task = session.dataTask(with: request)
        do {
            return try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { done in
                    lock.withLock { jobs[task.taskIdentifier] = Job(limit: limit, done: done) }
                    guard !Task.isCancelled else {
                        take(task)?.done.resume(throwing: CancellationError())
                        return
                    }
                    task.resume()
                }
            } onCancel: { task.cancel() }
        } catch {
            let ns = error as NSError
            guard ns.domain == NSURLErrorDomain, ns.code == NSURLErrorCancelled, !Task.isCancelled else { throw error }
            throw BridgeError(MacKey.refusal)
        }
    }

    private func take(_ task: URLSessionTask) -> Job? {
        lock.withLock { jobs.removeValue(forKey: task.taskIdentifier) }
    }

    private func job(_ task: URLSessionTask) -> Job? {
        lock.withLock { jobs[task.taskIdentifier] }
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let (answer, credential) = MacKey.answer(challenge)
        completionHandler(answer, credential)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let job = job(dataTask), response.expectedContentLength > Int64(job.limit) else {
            completionHandler(.allow)
            return
        }
        job.tooBig = true
        completionHandler(.cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let job = job(dataTask), !job.tooBig else { return }
        guard job.data.count + data.count <= job.limit else {
            job.tooBig = true
            job.data = Data()
            dataTask.cancel()
            return
        }
        job.data.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let job = take(task) else { return }
        if job.tooBig {
            job.done.resume(throwing: BridgeError("reply is over \(job.limit) bytes"))
        } else if let error {
            job.done.resume(throwing: error)
        } else if let response = task.response as? HTTPURLResponse {
            job.done.resume(returning: (job.data, response))
        } else {
            job.done.resume(throwing: BridgeError("bad reply"))
        }
    }
}
