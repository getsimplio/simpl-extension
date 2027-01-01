import Foundation

/// The wallet's data on disk. The vault inside is already encrypted with the wallet
/// password; iOS encrypts the files again while the phone is locked. They stay out of
/// iCloud and computer backups: the recovery phrase is the only backup.
final class WalletFiles {
    enum Name: String {
        case wallet, page
    }

    private func url(_ name: Name) throws -> URL {
        var folder = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appendingPathComponent("wallet", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        return folder.appendingPathComponent("\(name.rawValue).json")
    }

    /// nil only when the file was never written. A file that can't be read throws, so the
    /// app never takes a wallet it couldn't open for an empty one and writes over it.
    func read(_ name: Name) throws -> String? {
        do {
            return try String(contentsOf: try url(name), encoding: .utf8)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
    }

    func write(_ name: Name, _ text: String) throws {
        try Data(text.utf8).write(to: try url(name), options: [.atomic, .completeFileProtection])
    }
}
