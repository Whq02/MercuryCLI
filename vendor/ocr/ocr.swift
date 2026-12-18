import Foundation
import ImageIO
import PDFKit
import Vision

func stop(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

func languages() -> [String] {
  guard let found = try? VNRecognizeTextRequest().supportedRecognitionLanguages() else {
    stop("Vision recognition languages are unavailable")
  }
  return found
}

let arguments = CommandLine.arguments
if arguments.count > 1 && arguments[1] == "languages" {
  print(languages().joined(separator: "\n"))
  exit(0)
}
var data = FileHandle.standardInput.readDataToEndOfFile()
if arguments.count > 2 && arguments[1] == "page" {
  guard let document = PDFDocument(data: data) else { stop("The PDF could not be opened") }
  let number = Int(arguments[2]) ?? 0
  if number < 1 || number > document.pageCount { stop("The PDF page does not exist") }
  guard let page = document.page(at: number - 1) else { stop("The PDF page could not be rendered") }
  guard let rendered = page.thumbnail(of: CGSize(width: 2400, height: 2400), for: .mediaBox).tiffRepresentation else {
    stop("The PDF page has no image representation")
  }
  data = rendered
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = languages()
if #available(macOS 13.0, *) {
  request.automaticallyDetectsLanguage = true
}
do {
  try VNImageRequestHandler(data: data, options: [:]).perform([request])
} catch {
  stop(error.localizedDescription)
}
let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
FileHandle.standardOutput.write(lines.joined(separator: "\n").data(using: .utf8)!)
