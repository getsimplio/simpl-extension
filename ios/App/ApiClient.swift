import Foundation

/// Requests to the simpl API. Its CORS rules list browser origins, which an app is not,
/// so these calls go through the app itself. No other host is reachable this way.
final class ApiClient {
    private static let host = "api.getsimpl.io"
    private static let methods: Set<String> = ["GET", "POST"]

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.timeoutIntervalForRequest = 60
        return URLSession(configuration: configuration, delegate: StayOnHost(host: ApiClient.host), delegateQueue: nil)
    }()

    func send(_ body: [String: Any]) async throws -> [String: Any] {
        guard let text = body["url"] as? String, let url = URL(string: text),
              url.scheme == "https", url.host == Self.host, url.port == nil, url.user == nil,
              let method = body["method"] as? String, Self.methods.contains(method)
        else { throw NativeError.refused }

        var request = URLRequest(url: url)
        request.httpMethod = method
        for (name, value) in body["headers"] as? [String: String] ?? [:] {
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let payload = body["body"] as? String { request.httpBody = Data(payload.utf8) }

        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse
        else { throw NativeError.network }

        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name.lowercased()] = value }
        }
        // The body is already decoded, so these no longer describe it.
        headers["content-encoding"] = nil
        headers["content-length"] = nil
        return ["status": http.statusCode, "headers": headers, "body": data.base64EncodedString()]
    }
}

private final class StayOnHost: NSObject, URLSessionTaskDelegate {
    private let host: String
    init(host: String) { self.host = host }

    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let allowed = request.url?.scheme == "https" && request.url?.host == host
        completionHandler(allowed ? request : nil)
    }
}
