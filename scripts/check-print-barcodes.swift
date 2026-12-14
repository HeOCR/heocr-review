import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
    let lines = try String(contentsOfFile: path, encoding: .utf8).split(separator: "\n")
    for line in lines {
        let columns = line.split(separator: "\t")
        let image = URL(fileURLWithPath: String(columns[0]))
        let expected = String(columns[1])
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.code128]
        try VNImageRequestHandler(url: image).perform([request])
        guard request.results?.compactMap(\.payloadStringValue) == [expected] else {
            throw NSError(domain: "PrintBarcode", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Barcode differs from the manifest: \(image.lastPathComponent)"
            ])
        }
    }
    print("\(lines.count) Code 128 barcodes verified")
}
