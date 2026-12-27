import Foundation
import Rewriter
import SwiftParser
import SwiftSyntax

// simulator-trace <folder>
//
// Reads the Swift modules of an app from its input, as `[{ "name": "App", "files": [...], "untraced": [...] }]`. Writes
// a traced copy of each of the files that has views into the folder, with `sites.json`, which says what each id in them
// stands for. Prints the compiler flags for a build that uses the copies in place of the files. The folder is to be
// kept between builds.

struct Input: Decodable {
    let name: String
    let files: [String]
    /// Files to be compiled as they are: a package's, or ones that another module compiles too.
    let untraced: [String]
}

/// Kept from one run to the next.
struct State: Codable {
    struct File: Codable {
        /// Part of every id in the file's copy.
        let number: Int
        /// The dates of the file, and whether it had a copy, when it was last compiled.
        var changed: Date?
        var isTraced = false
    }
    var files: [String: File] = [:]
    /// By module, the file whose copy carries the support code, for as long as it is traced.
    var support: [String: String] = [:]
    /// Xcode compiles a file again when the file itself changes, and knows nothing of its copy. When only a copy
    /// changed, because of another file or another version of this tool, new flags make it compile all of them. Starts
    /// anywhere, so that the flags are new too when this state was lost.
    var generation = Int.random(in: 0..<1 << 30)

    /// Notes what the compiler is given for a file: the file, or a copy, which `isNew` when it is another than before.
    mutating func gives(_ source: Source, isTraced: Bool, isNew: Bool = false) {
        guard let before = files[source.file] else { return }
        if before.changed == source.changed, isNew || isTraced != before.isTraced { generation += 1 }
        files[source.file] = File(number: before.number, changed: source.changed, isTraced: isTraced)
    }
}

struct Table: Encodable {
    let sites: [Site]
    /// When each traced file was last changed, in milliseconds.
    let changed: [String: Double]
    let components: [String]
    let several: [String]
    let open: [String]
}

/// Makes the compiler read each copy in place of its original, and name the original in errors.
struct Overlay: Encodable {
    struct Root: Encodable {
        let type = "file"
        let name: String
        let contents: String
        enum CodingKeys: String, CodingKey { case type, name, contents = "external-contents" }
    }
    let version = 0
    let caseSensitive = "false"
    let useExternalNames = "false"
    let roots: [Root]
    enum CodingKeys: String, CodingKey {
        case version, roots, caseSensitive = "case-sensitive", useExternalNames = "use-external-names"
    }
}

struct Source {
    let file: String
    let changed: Date?
    let tree: SourceFileSyntax

    /// Of a large package, few files say something about views.
    static func mentionsViews(_ file: String) throws -> Bool {
        try String(contentsOfFile: file, encoding: .utf8).contains("some View")
    }

    init(file: String) throws {
        self.file = file
        changed = try FileManager.default.attributesOfItem(atPath: file)[.modificationDate] as? Date
        tree = Parser.parse(source: try String(contentsOfFile: file, encoding: .utf8))
    }
    /// The compiler names what is wrong in the original better than in a copy.
    var isTraceable: Bool {
        !tree.hasError
            && tree.statements.contains {
                $0.item.as(ImportDeclSyntax.self)?.path.first?.name.text == "SwiftUI"
            }
    }
    /// The overlay goes by a path's spelling. Xcode resolves links, but leaves out `/private`.
    var spellings: Set<String> {
        [file, URL(filePath: file).resolvingSymlinksInPath().path, String(file.trimmingPrefix("/private"))]
    }
}

/// Says whether the file was another before. One that stays as it is keeps its date.
func write(_ data: Data, to file: URL) throws -> Bool {
    if let old = try? Data(contentsOf: file), old == data { return false }
    try data.write(to: file, options: .atomic)
    return true
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("usage: simulator-trace <folder> < modules.json\n".utf8))
    exit(64)
}
let folder = URL(filePath: CommandLine.arguments[1], directoryHint: .isDirectory)
let inputs = try JSONDecoder().decode([Input].self, from: FileHandle.standardInput.readToEnd() ?? Data())

try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
let stateFile = folder.appending(path: "state.json")
var state = (try? JSONDecoder().decode(State.self, from: Data(contentsOf: stateFile))) ?? State()

let sources = try inputs.map { input in
    let files = try input.files.map(Source.init)
    return (
        name: input.name, traced: files.filter(\.isTraceable),
        untraced: try files.filter { !$0.isTraceable } + input.untraced.filter(Source.mentionsViews).map(Source.init)
    )
}
let alone = sources.map { Module($0.traced.map(\.tree), untraced: $0.untraced.map(\.tree)) }
let modules = alone.map { module in alone.reduce(into: module) { $0.use($1) } }

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
let support = String(decoding: PackageResources.Support_swift_txt, as: UTF8.self)
var sites: [Site] = []
var open = Set<String>()
var changed: [String: Double] = [:]
var roots: [Overlay.Root] = []

var nextNumber = (state.files.values.map(\.number).max() ?? -1) + 1
for source in sources.flatMap({ $0.traced + $0.untraced }) where state.files[source.file] == nil {
    state.files[source.file] = State.File(number: nextNumber)
    nextNumber += 1
}

for ((name, traced, untraced), module) in zip(sources, modules) {
    for source in untraced { state.gives(source, isTraced: false) }
    var rewrites: [(source: Source, number: Int, rewrite: Rewrite)] = []
    for source in traced {
        guard let number = state.files[source.file]?.number else { continue }
        let rewrite = rewrite(source.tree, file: source.file, number: number, in: module)
        if rewrite.sites.isEmpty {
            state.gives(source, isTraced: false)
        } else {
            rewrites.append((source, number, rewrite))
        }
    }
    if !rewrites.contains(where: { $0.source.file == state.support[name] }) {
        state.support[name] = rewrites.first?.source.file
    }
    for (source, number, rewrite) in rewrites {
        let copy = folder.appending(path: "\(number)-\(URL(filePath: source.file).lastPathComponent)")
        let text = rewrite.text + (source.file == state.support[name] ? "\n" + support : "")
        state.gives(source, isTraced: true, isNew: try write(Data(text.utf8), to: copy))
        sites += rewrite.sites
        open.formUnion(rewrite.open)
        changed[source.file] = source.changed.map { $0.timeIntervalSince1970 * 1000 }
        roots += source.spellings.sorted().map { Overlay.Root(name: $0, contents: copy.path) }
    }
}

let table = Table(
    sites: sites, changed: changed, components: Set(modules.flatMap(\.components)).sorted(),
    several: Set(modules.flatMap(\.several)).sorted(), open: open.sorted())
let overlay = folder.appending(path: "overlay.yaml")
_ = try write(encoder.encode(table), to: folder.appending(path: "sites.json"))
_ = try write(encoder.encode(Overlay(roots: roots)), to: overlay)
_ = try write(encoder.encode(state), to: stateFile)
print("-vfsoverlay \"\(overlay.path)\" -D DROIDEX_TRACE_\(state.generation)")
