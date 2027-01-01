import AVFoundation
import UIKit

/// Full-screen camera that returns the first QR code it sees, or nil when closed.
final class QrScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "io.getsimpl.wallet.camera")
    private var preview: AVCaptureVideoPreviewLayer?
    private var finish: ((String?) -> Void)?

    @MainActor
    static func scan(from parent: UIViewController) async throws -> String? {
        guard parent.presentedViewController == nil else { throw NativeError.failed }
        guard await AVCaptureDevice.requestAccess(for: .video) else { throw NativeError.unavailable }
        let scanner = QrScannerController()
        guard scanner.prepare() else { throw NativeError.unavailable }
        scanner.modalPresentationStyle = .fullScreen
        return await withCheckedContinuation { continuation in
            scanner.finish = { continuation.resume(returning: $0) }
            parent.present(scanner, animated: true)
        }
    }

    private func prepare() -> Bool {
        guard let camera = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
        else { return false }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return false }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
        output.metadataObjectTypes = [.qr]
        output.setMetadataObjectsDelegate(self, queue: .main)
        return true
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        preview = layer

        let frame = UIView()
        frame.layer.borderColor = UIColor.white.cgColor
        frame.layer.borderWidth = 2
        frame.layer.cornerRadius = 6
        let close = UIButton(type: .close, primaryAction: UIAction { [weak self] _ in self?.end(nil) })
        close.overrideUserInterfaceStyle = .dark
        for item in [frame, close] {
            item.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(item)
        }
        NSLayoutConstraint.activate([
            frame.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            frame.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            frame.widthAnchor.constraint(equalTo: view.widthAnchor, multiplier: 0.68),
            frame.heightAnchor.constraint(equalTo: frame.widthAnchor),
            close.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            close.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            close.widthAnchor.constraint(equalToConstant: 44),
            close.heightAnchor.constraint(equalToConstant: 44),
        ])
        sessionQueue.async { [session] in session.startRunning() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput objects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let code = objects.first as? AVMetadataMachineReadableCodeObject, let text = code.stringValue else { return }
        end(text)
    }

    private func end(_ text: String?) {
        guard let finish else { return }
        self.finish = nil
        sessionQueue.async { [session] in session.stopRunning() }
        dismiss(animated: true) { finish(text) }
    }
}
