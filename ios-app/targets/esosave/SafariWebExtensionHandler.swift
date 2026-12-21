import SafariServices
import Vision
import UIKit
import os.log

// The extension's native side. The page script asks, through the background script:
//   ping                -> is the app here, does it scan, can it reach the ESO Save board
//   scans               -> the pages the app scanned and left in the shared container
//                          (a facesheet also carries the text read off its pages)
//   consume {id}        -> that scan has been attached; drop it
//   ocr {image: base64} -> the text on one image (an uploaded facesheet, for the fill)
let appGroup = "group.com.ruralmedems.esosave"

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        var message: [String: Any] = [:]
        if let m = item?.userInfo?[SFExtensionMessageKey] as? [String: Any] { message = m }
        else if let m = item?.userInfo?["message"] as? [String: Any] { message = m }
        let type = message["type"] as? String ?? ""
        var reply: [String: Any] = ["ok": true]
        switch type {
        case "ping":
            reply = ["ok": true, "scanner": true, "monitor": true, "app": Bundle.main.bundleIdentifier ?? ""] // monitor: this app can reach the ESO Save board
        case "scans":
            reply = ["ok": true, "scans": Scans.list()]
        case "claim":
            if let id = message["id"] as? String, let scan = Scans.claim(id) { reply = ["ok": true, "scan": scan] }
            else { reply = ["ok": true, "scan": NSNull()] }
        case "consume":
            if let id = message["id"] as? String { Scans.consume(id) }
        case "ocr":
            if let b64 = message["image"] as? String, let data = Data(base64Encoded: b64), let img = UIImage(data: data) {
                reply = ["ok": true, "text": OCR.text(of: img)]
            } else {
                reply = ["ok": false, "error": "no image"]
            }
        default:
            break
        }
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: reply]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}

enum Scans {
    static var dir: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?.appendingPathComponent("scans", isDirectory: true)
    }
    static var takenDir: URL? { dir?.appendingPathComponent("taken", isDirectory: true) }
    static func safe(_ id: String) -> String { id.replacingOccurrences(of: "/", with: "").replacingOccurrences(of: "..", with: "") }
    // A claim is a lease: a tab that took a scan and died mid-upload (the crew left the page)
    // must not strand the pages, so a claimed scan not consumed within the lease is listed again.
    static let leaseMs: Double = 180000
    static func read(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url), let scan = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return scan
    }
    // Every scan the app left and no tab holds, oldest first, without the pages.
    static func list() -> [[String: Any]] {
        var out: [[String: Any]] = []
        let now = Date().timeIntervalSince1970 * 1000
        for (d, claimed) in [(dir, false), (takenDir, true)] {
            guard let d = d, let names = try? FileManager.default.contentsOfDirectory(atPath: d.path) else { continue }
            for name in names.sorted() where name.hasSuffix(".json") {
                guard let scan = read(d.appendingPathComponent(name)) else { continue }
                if claimed, let t = scan["takenAt"] as? Double, now - t < leaseMs { continue }
                var head: [String: Any] = [:]
                for k in ["id", "type", "record", "incident", "at"] { if let v = scan[k] { head[k] = v } }
                out.append(head)
            }
        }
        return out
    }
    // One tab takes the scan: the file moves aside so no other tab lists it again while the lease
    // runs. A facesheet gets its text read here, once; a scan taken again keeps the text it had.
    static func claim(_ id: String) -> [String: Any]? {
        guard let dir = dir, let taken = takenDir else { return nil }
        let from = dir.appendingPathComponent(safe(id) + ".json"), to = taken.appendingPathComponent(safe(id) + ".json")
        try? FileManager.default.createDirectory(at: taken, withIntermediateDirectories: true)
        var again = false
        if FileManager.default.fileExists(atPath: from.path) {
            guard (try? FileManager.default.moveItem(at: from, to: to)) != nil else { return nil }
        } else {
            guard let old = read(to) else { return nil }
            let now = Date().timeIntervalSince1970 * 1000
            if let t = old["takenAt"] as? Double, now - t < leaseMs { return nil } // another tab holds it
            again = true
        }
        guard var scan = read(to) else { return nil }
        scan["takenAt"] = Date().timeIntervalSince1970 * 1000
        scan["takenBefore"] = again
        if (scan["type"] as? String) == "Facesheet", scan["text"] == nil, let pages = scan["pages"] as? [String] {
            var text = ""
            for p in pages { if let d = Data(base64Encoded: p), let img = UIImage(data: d) { text += OCR.text(of: img) + "\n" } }
            scan["text"] = text
        }
        if let d = try? JSONSerialization.data(withJSONObject: scan) { try? d.write(to: to) }
        return scan
    }
    static func consume(_ id: String) {
        for d in [dir, takenDir].compactMap({ $0 }) { try? FileManager.default.removeItem(at: d.appendingPathComponent(safe(id) + ".json")) }
    }
}

enum OCR {
    // The text on a page, read twice: once as printed (no spelling correction, so a name or a
    // number is never "corrected" into something else) and once with correction on and the
    // facesheet's own labels taught as words (so a label the plain read misspelt still reads).
    // The second read follows the first, and the fill takes the first value it finds for each
    // label, so the plain read wins wherever both have it. Small print is enlarged first.
    static let labels = ["Patient", "Guarantor", "Subscriber", "Insurance", "Insured", "Policy", "Coverage", "Primary", "Secondary", "DOB", "SSN", "MRN", "Sex", "Gender", "Race", "Ethnicity", "Address", "City", "State", "Zip", "Phone", "Mobile", "Cell", "Employer", "Relationship", "Marital", "Religion", "Language", "Account", "Admit", "Attending", "Physician", "Medicare", "Medicaid", "Group", "Payor", "Payer", "Carrier", "Name", "Birth", "Home"]
    static func text(of image: UIImage) -> String {
        let img = enlarged(image)
        let plain = read(img, correct: false)
        let corrected = read(img, correct: true)
        if corrected.isEmpty || corrected == plain { return plain }
        return plain + "\n— second read —\n" + corrected
    }
    // a page narrower than 2400 px is drawn larger before reading: small print reads better
    static func enlarged(_ image: UIImage) -> UIImage {
        let w = image.size.width * image.scale
        guard w > 0, w < 2400 else { return image }
        let f = 2400 / w
        let size = CGSize(width: image.size.width * f, height: image.size.height * f)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }
    // one line per printed row, top to bottom, the cells of a row (a label and its value, the
    // two columns of a facesheet) left to right separated by " | "
    static func read(_ image: UIImage, correct: Bool) -> String {
        guard let cg = image.cgImage else { return "" }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = correct
        if correct { request.customWords = labels }
        let handler = VNImageRequestHandler(cgImage: cg, orientation: cgOrientation(image.imageOrientation), options: [:])
        do { try handler.perform([request]) } catch { return "" }
        let obs = (request.results ?? []).compactMap { o -> (String, CGRect)? in
            guard let t = o.topCandidates(1).first?.string, !t.isEmpty else { return nil }
            return (t, o.boundingBox)
        }
        // Vision's origin is the bottom-left corner: higher midY is higher on the page
        let sorted = obs.sorted { $0.1.midY > $1.1.midY }
        var rows: [[(String, CGRect)]] = []
        for o in sorted {
            if let last = rows.last, let first = last.first {
                let tol = max(first.1.height, o.1.height) * 0.6
                if abs(first.1.midY - o.1.midY) <= tol { rows[rows.count - 1].append(o); continue }
            }
            rows.append([o])
        }
        return rows.map { row in row.sorted { $0.1.minX < $1.1.minX }.map { $0.0 }.joined(separator: " | ") }.joined(separator: "\n")
    }
    static func cgOrientation(_ o: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch o {
        case .up: return .up
        case .down: return .down
        case .left: return .left
        case .right: return .right
        case .upMirrored: return .upMirrored
        case .downMirrored: return .downMirrored
        case .leftMirrored: return .leftMirrored
        case .rightMirrored: return .rightMirrored
        @unknown default: return .up
        }
    }
}
