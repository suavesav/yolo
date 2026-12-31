import UIKit

final class ApproveViewController: SignSheet {
    private let request: MergeRequest

    init(request: MergeRequest, sign: @escaping @MainActor () async throws -> String,
         done: @escaping (Result<String, Error>) -> Void) {
        self.request = request
        let count = request.files.count + request.more
        super.init(heading: "Change to yolo",
                   sub: "\(count) \(count == 1 ? "file" : "files"), commit \(request.head.prefix(7))",
                   action: "Merge with \(MergeKey.unlockName)", sign: sign, done: done)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func fill(_ list: UIStackView) {
        let what = label(request.request, size: 15, color: Appearance.ink)
        list.addArrangedSubview(what)
        list.setCustomSpacing(16, after: what)
        for file in request.files { list.addArrangedSubview(row(file)) }
        if request.more > 0 { list.addArrangedSubview(label("and \(request.more) more", size: 13, color: Appearance.dim)) }
    }

    private func row(_ file: MergeRequest.File) -> UIView {
        let path = label(file.path, size: 13, color: Appearance.ink)
        path.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        path.lineBreakMode = .byCharWrapping
        path.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let counts = file.binary == true
            ? [label("binary", size: 13, color: Appearance.bad)]
            : [label("+\(file.add)", size: 13, color: Appearance.ok), label("-\(file.del)", size: 13, color: Appearance.bad)]
        for count in counts {
            count.setContentHuggingPriority(.required, for: .horizontal)
            count.setContentCompressionResistancePriority(.required, for: .horizontal)
        }
        let row = UIStackView(arrangedSubviews: [path] + counts)
        row.alignment = .firstBaseline
        row.spacing = 8
        return row
    }
}
