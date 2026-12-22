// Local-only image classification, OCR, feature prints and review sheets.
import Foundation
import Vision
import ImageIO
import AppKit

func rows() throws -> [[String: Any]] {
    guard let rows = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [[String: Any]] else {
        throw NSError(domain: "Expected a JSON array on stdin", code: 1)
    }
    return rows
}
func thumbnail(_ path: String, size: Int) throws -> CGImage {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(src, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size
          ] as CFDictionary) else { throw NSError(domain: "Cannot decode \(path)", code: 2) }
    return image
}
let args = Array(CommandLine.arguments.dropFirst())
func value(_ flag: String, _ fallback: String) -> String {
    guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return fallback }
    return args[i + 1]
}
let command = args.first ?? "help"
do {
    if command == "scan" {
        let input = try rows(), lock = NSLock(), queue = OperationQueue()
        queue.maxConcurrentOperationCount = max(1, min(8, Int(value("--jobs", "4")) ?? 4))
        let features = value("--features", "")
        if !features.isEmpty { try FileManager.default.createDirectory(atPath: features, withIntermediateDirectories: true) }
        var done = 0
        for row in input { queue.addOperation { autoreleasepool {
            let id = row["id"] as! String
            var out: [String: Any] = ["id": id]
            do {
                let image = try thumbnail(row["path"] as! String, size: 1600)
                let classify = VNClassifyImageRequest(), text = VNRecognizeTextRequest()
                text.recognitionLevel = args.contains("--accurate") ? .accurate : .fast
                text.usesLanguageCorrection = args.contains("--accurate")
                let fp = VNGenerateImageFeaturePrintRequest()
                fp.imageCropAndScaleOption = .scaleFit
                fp.revision = VNGenerateImageFeaturePrintRequest.supportedRevisions.contains(2) ? 2 : 1
                try VNImageRequestHandler(cgImage: image).perform([classify, text, fp])
                out["labels"] = (classify.results ?? []).prefix(25).map { ["label": $0.identifier, "confidence": $0.confidence] }
                out["text"] = (text.results ?? []).compactMap { o -> [String: Any]? in
                    guard let candidate = o.topCandidates(1).first else { return nil }
                    return ["text": candidate.string, "confidence": candidate.confidence,
                            "x": o.boundingBox.minX, "y": o.boundingBox.minY]
                }
                out["width"] = image.width; out["height"] = image.height
                out["featureRevision"] = fp.revision
                out["osVersion"] = ProcessInfo.processInfo.operatingSystemVersionString
                if !features.isEmpty, let observation = fp.results?.first {
                    let path = URL(fileURLWithPath: features).appendingPathComponent(id + ".archive")
                    try NSKeyedArchiver.archivedData(withRootObject: observation, requiringSecureCoding: true).write(to: path, options: .atomic)
                }
            } catch { out["error"] = String(describing: error) }
            lock.lock(); defer { lock.unlock() }
            if let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]) {
                FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
            }
            done += 1
            if done % 100 == 0 { FileHandle.standardError.write(Data("Analysed \(done)/\(input.count)\n".utf8)) }
        } } }
        queue.waitUntilAllOperationsAreFinished()
    } else if command == "sheets" {
        let input = try rows(), folder = value("--output", ".")
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        let cols = 8, pageSize = 64, tileW = 220, tileH = 240
        for start in stride(from: 0, to: input.count, by: pageSize) {
            let chunk = Array(input[start..<min(start + pageSize, input.count)])
            let width = cols * tileW, height = ((chunk.count + cols - 1) / cols) * tileH
            guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
                let context = NSGraphicsContext(bitmapImageRep: bitmap) else { throw NSError(domain: "Cannot create sheet", code: 3) }
            NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = context
            NSColor(white: 0.12, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: width, height: height).fill()
            for (n, row) in chunk.enumerated() {
                let x = (n % cols) * tileW, top = height - (n / cols) * tileH
                do {
                    let cg = try thumbnail(row["path"] as! String, size: 640)
                    let scale = min(210.0 / Double(cg.width), 210.0 / Double(cg.height))
                    let w = Double(cg.width) * scale, h = Double(cg.height) * scale
                    NSImage(cgImage: cg, size: .zero).draw(in: NSRect(x: Double(x) + (210-w)/2, y: Double(top)-210+(210-h)/2, width: w, height: h))
                } catch {
                    ("Decode failed" as NSString).draw(at: NSPoint(x: x+5, y: top-100), withAttributes: [.foregroundColor: NSColor.red])
                }
                let id = row["id"] as! String
                let label = "\(start+n) · \(id.prefix(18))"
                (label as NSString).draw(at: NSPoint(x: x+5, y: top-232), withAttributes: [.foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 12)])
            }
            context.flushGraphics(); NSGraphicsContext.restoreGraphicsState()
            guard let data = bitmap.representation(using: .png, properties: [:]) else { throw NSError(domain: "Cannot encode sheet", code: 4) }
            try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("sheet-\(start/pageSize).png"), options: .atomic)
        }
    } else if command == "compare" {
        let input = try rows(), folder = value("--features", ".")
        let threshold = Float(value("--threshold", "0.5")) ?? 0.5
        var prints: [(String, VNFeaturePrintObservation)] = []
        for row in input {
            let id = row["id"] as! String
            let data = try Data(contentsOf: URL(fileURLWithPath: folder).appendingPathComponent(id + ".archive"))
            guard let fp = try NSKeyedUnarchiver.unarchivedObject(ofClass: VNFeaturePrintObservation.self, from: data) else { throw NSError(domain: "Invalid feature print", code: 5) }
            prints.append((id, fp))
        }
        var pairs: [[String: Any]] = []
        for a in prints.indices { for b in (a+1)..<prints.count {
            var distance: Float = 0
            try prints[a].1.computeDistance(&distance, to: prints[b].1)
            if distance <= threshold { pairs.append(["a": prints[a].0, "b": prints[b].0, "distance": distance]) }
        } }
        pairs.sort { ($0["distance"] as! Float) < ($1["distance"] as! Float) }
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: pairs, options: [.sortedKeys]))
    } else { throw NSError(domain: "Expected scan, sheets or compare", code: 6) }
} catch {
    FileHandle.standardError.write(Data("eyetoo-review: \(error)\n".utf8)); exit(1)
}
