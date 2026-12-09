import Foundation
import Vision
import AppKit
import CoreImage

struct NormBox: Codable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct AltCandidate: Codable {
    let text: String
    let confidence: Double
}

struct OcrObservation: Codable {
    let text: String
    let confidence: Double
    let alternatives: [AltCandidate]
    let box: NormBox
}

struct CropSpec: Codable {
    let id: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct OcrResponse: Codable {
    let width: Int
    let height: Int
    let skewDeg: Double
    let observations: [OcrObservation]
    let crops: [String: [OcrObservation]]
}

func makeVisionRequest(fastFallback: Bool = false) -> VNRecognizeTextRequest {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = fastFallback ? .fast : .accurate
    req.usesLanguageCorrection = false
    req.automaticallyDetectsLanguage = false
    req.recognitionLanguages = ["en-US"]
    req.minimumTextHeight = 0.004
    return req
}

func extractObservations(from cgImage: CGImage) throws -> (observations: [OcrObservation], medianSkewDeg: Double) {
    var req = makeVisionRequest(fastFallback: false)
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([req])
    } catch {
        // Fallback to .fast recognition if Neural Engine / E5RT fails transiently
        req = makeVisionRequest(fastFallback: true)
        try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([req])
    }
    let results = req.results ?? []
    var out: [OcrObservation] = []
    var skewSamples: [Double] = []
    out.reserveCapacity(results.count)
    for obs in results {
        let cands = obs.topCandidates(3)
        guard let top = cands.first else { continue }
        let b = obs.boundingBox
        let box = NormBox(
            x: max(0.0, Double(b.minX)),
            y: max(0.0, Double(1.0 - b.maxY)),
            w: min(1.0, Double(b.width)),
            h: min(1.0, Double(b.height))
        )
        let alts = cands.map { AltCandidate(text: $0.string, confidence: Double($0.confidence)) }
        out.append(OcrObservation(
            text: top.string,
            confidence: Double(top.confidence),
            alternatives: alts,
            box: box
        ))

        // Estimate skew from long multi-character lines
        let str = top.string
        if str.count >= 14, let rStart = str.index(str.startIndex, offsetBy: 2, limitedBy: str.endIndex),
           let rEnd = str.index(str.endIndex, offsetBy: -2, limitedBy: str.startIndex),
           rStart < rEnd {
            if let leftRect = try? top.boundingBox(for: str.startIndex..<rStart),
               let rightRect = try? top.boundingBox(for: rEnd..<str.endIndex) {
                let dx = Double(rightRect.boundingBox.midX - leftRect.boundingBox.midX)
                let dy = Double(rightRect.boundingBox.midY - leftRect.boundingBox.midY)
                if dx > 0.15 {
                    let deg = atan2(dy, dx) * 180.0 / Double.pi
                    skewSamples.append(deg)
                }
            }
        }
    }
    var medSkew = 0.0
    if skewSamples.count >= 4 {
        let sorted = skewSamples.sorted()
        medSkew = sorted[sorted.count / 2]
    }
    return (out, medSkew)
}

func run() throws {
    let args = CommandLine.arguments
    guard args.count >= 2 else {
        fputs("Usage: vision-ocr <image_path> [--crops-json <path>]\n", stderr)
        exit(2)
    }

    let imagePath = args[1]
    var cropsJsonPath: String? = nil
    var i = 2
    while i < args.count {
        if args[i] == "--crops-json", i + 1 < args.count {
            cropsJsonPath = args[i + 1]
            i += 2
        } else {
            i += 1
        }
    }

    let url = URL(fileURLWithPath: imagePath)
    guard let ciOrig = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else {
        fputs("Failed to decode image at \(imagePath)\n", stderr)
        exit(1)
    }

    // Normalize origin to (0, 0)
    let extent = ciOrig.extent
    let normalized = ciOrig.transformed(by: CGAffineTransform(translationX: -extent.origin.x, y: -extent.origin.y))
    let origW = Int(round(normalized.extent.width))
    let origH = Int(round(normalized.extent.height))
    guard origW > 0, origH > 0 else {
        fputs("Invalid image dimensions\n", stderr)
        exit(1)
    }

    // Adaptive upscaling so small directory text reaches ~2200-2600px width
    let targetWidth: Double = 2200.0
    var scale = max(1.0, min(3.2, targetWidth / Double(origW)))
    if Double(origH) * scale > 4200.0 {
        scale = max(1.0, 4200.0 / Double(origH))
    }

    var processed = normalized
    if scale > 1.05 {
        let scaleFilter = CIFilter(name: "CILanczosScaleTransform")!
        scaleFilter.setValue(normalized, forKey: kCIInputImageKey)
        scaleFilter.setValue(scale, forKey: kCIInputScaleKey)
        scaleFilter.setValue(1.0, forKey: kCIInputAspectRatioKey)
        if let scaled = scaleFilter.outputImage {
            processed = scaled
        }
    }

    let sharpFilter = CIFilter(name: "CISharpenLuminance")!
    sharpFilter.setValue(processed, forKey: kCIInputImageKey)
    sharpFilter.setValue(0.5, forKey: kCIInputSharpnessKey)
    let sharpened = sharpFilter.outputImage ?? processed

    let ctx = CIContext()
    guard let cgFull = ctx.createCGImage(sharpened, from: sharpened.extent) else {
        fputs("Failed to render processed CGImage\n", stderr)
        exit(1)
    }

    let (observations, skewDeg) = cropsJsonPath == nil
        ? try extractObservations(from: cgFull)
        : ([], 0.0)

    var cropResults: [String: [OcrObservation]] = [:]

    if let cropsPath = cropsJsonPath {
        let data = try Data(contentsOf: URL(fileURLWithPath: cropsPath))
        let specs = try JSONDecoder().decode([CropSpec].self, from: data)
        let fullW = Double(cgFull.width)
        let fullH = Double(cgFull.height)

        for spec in specs {
            let rx = max(0.0, min(1.0, spec.x)) * fullW
            let ry = max(0.0, min(1.0, spec.y)) * fullH
            let rw = max(4.0, min(fullW - rx, spec.w * fullW))
            let rh = max(4.0, min(fullH - ry, spec.h * fullH))
            let cropRect = CGRect(x: rx, y: ry, width: rw, height: rh)
            guard let cgCrop = cgFull.cropping(to: cropRect) else { continue }

            // Add clean white margin around cropped strip so edge characters never clip
            let pad = 24
            let paddedW = cgCrop.width + pad * 2
            let paddedH = cgCrop.height + pad * 2
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            if let gCtx = CGContext(
                data: nil,
                width: paddedW,
                height: paddedH,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) {
                gCtx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
                gCtx.fill(CGRect(x: 0, y: 0, width: paddedW, height: paddedH))
                gCtx.draw(cgCrop, in: CGRect(x: pad, y: pad, width: cgCrop.width, height: cgCrop.height))
                if let paddedImg = gCtx.makeImage() {
                    let obs = try extractObservations(from: paddedImg).observations
                    cropResults[spec.id] = obs
                }
            } else {
                let obs = try extractObservations(from: cgCrop).observations
                cropResults[spec.id] = obs
            }
        }
    }

    let response = OcrResponse(
        width: origW,
        height: origH,
        skewDeg: skewDeg,
        observations: observations,
        crops: cropResults
    )
    let encoder = JSONEncoder()
    let outData = try encoder.encode(response)
    FileHandle.standardOutput.write(outData)
}

do {
    try run()
} catch {
    fputs("OCR error: \(error)\n", stderr)
    exit(1)
}
