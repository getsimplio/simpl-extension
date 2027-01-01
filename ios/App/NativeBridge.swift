import LocalAuthentication
import UIKit
import UniformTypeIdentifiers
import WebKit

/// The only way for the page to reach the phone. Every request is { op, … } and gets
/// one answer. Errors are short codes, never details that could hold a secret.
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var controller: WalletViewController?
    private let files = WalletFiles()
    private let api = ApiClient()

    init(controller: WalletViewController) {
        self.controller = controller
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol == AppOrigin.scheme, origin.host == AppOrigin.host,
              let body = message.body as? [String: Any],
              let op = body["op"] as? String
        else { return replyHandler(nil, "refused") }

        Task { @MainActor in
            do {
                replyHandler(try await self.run(op, body), nil)
            } catch let error as NativeError {
                replyHandler(nil, error.rawValue)
            } catch {
                replyHandler(nil, NativeError.failed.rawValue)
            }
        }
    }

    @MainActor
    private func run(_ op: String, _ body: [String: Any]) async throws -> Any {
        switch op {
        case "file.read":
            return try files.read(try file(body)) ?? NSNull()
        case "file.write":
            try files.write(try file(body), try string(body, "text"))
            return true
        case "biometry.kind":
            return BiometricKey.kind()
        case "biometry.create":
            return try await BiometricKey.create(id: try string(body, "id"), reason: try string(body, "reason"))
        case "biometry.read":
            return try await BiometricKey.read(id: try string(body, "id"), reason: try string(body, "reason"))
        case "clipboard.write":
            writeClipboard(try string(body, "text"), secret: body["secret"] as? Bool ?? false)
            return true
        case "clipboard.read":
            return UIPasteboard.general.string ?? ""
        case "qr.scan":
            guard let controller else { throw NativeError.failed }
            return try await QrScannerController.scan(from: controller) ?? NSNull()
        case "http":
            return try await api.send(body)
        case "appearance":
            controller?.setAppearance(dark: body["dark"] as? Bool ?? true, system: body["system"] as? Bool ?? false)
            return true
        default:
            throw NativeError.refused
        }
    }

    private func string(_ body: [String: Any], _ key: String) throws -> String {
        guard let value = body[key] as? String else { throw NativeError.refused }
        return value
    }

    private func file(_ body: [String: Any]) throws -> WalletFiles.Name {
        guard let name = WalletFiles.Name(rawValue: try string(body, "name")) else { throw NativeError.refused }
        return name
    }

    /// A recovery phrase or a private key stays on this phone and leaves the clipboard in two minutes.
    private func writeClipboard(_ text: String, secret: Bool) {
        let options: [UIPasteboard.OptionsKey: Any] = secret
            ? [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)]
            : [:]
        UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: text]], options: options)
    }
}

enum NativeError: String, Error {
    case refused, failed, cancelled, unavailable, network, aborted
}
