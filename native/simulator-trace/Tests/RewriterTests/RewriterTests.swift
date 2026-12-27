import Rewriter
import SwiftParser
import Testing

private let shared = Parser.parse(
    source: """
        struct Row: View { var body: some View { Text("a") } }
        struct Card: View { let icon: Image; var body: some View { icon } }
        struct Gap: View { var body: some View { Spacer() } }
        extension View { func pinned() -> some View { padding().background(Color.red) } }
        """)

private func rewritten(_ code: String) -> Rewrite {
    let tree = Parser.parse(source: code)
    return rewrite(tree, file: "/app/Page.swift", number: 0, in: Module([shared, tree]))
}
/// Rewrites statements as the body of a view.
private func body(_ code: String) -> String {
    let head = "struct Page: View { var body: some View {\n"
    let tail = "\n} }"
    return String(rewritten(head + code + tail).text.dropFirst(head.count).dropLast(tail.count))
}
private func page(_ code: String) -> Rewrite { rewritten("struct Page: View { var body: some View { \(code) } }") }
private func paints(_ code: String) -> Paint? { page(code).sites.first?.paints }

@Test func keepsLinesAndComments() {
    let code = """
        // What the page shows.
        VStack {
            Text(
                "a",
                comment: "b"
            )
            .padding() // after
            Row() /* last */
        }
        """
    let expected = """
        // What the page shows.
        __dx(0, VStack {
            __dx(1, Text(
                "a",
                comment: "b"
            ))
            .padding() // after
            __dx(2, Row()) /* last */
        })
        """
    #expect(body(code) == expected)
}

@Test func leavesModifiersInConditionsAlone() {
    let code = "VStack { Row() }\n#if DEBUG\n.bold()\n#endif"
    #expect(body(code) == "VStack { __dx(0, Row()) }\n#if DEBUG\n.bold()\n#endif")
}

@Test func keepsTheAppsOwnOpacity() {
    let own = "struct Badge: View { func opacity(_ by: Int) -> some View { padding() }\nvar body: some View { Text(\"a\") } }\n"
    let badge = rewritten(own + "struct Page: View { var body: some View { Badge().opacity(8) } }")
    #expect(badge.text.hasSuffix("__dx(2, Badge().opacity(8)) } }"))
    let shared = "extension View { func opacity(_ level: Level) -> some View { padding() } }\n"
    let text = rewritten(shared + "struct Page: View { var body: some View { Text(\"a\").opacity(.low) } }")
    #expect(text.text.hasSuffix("__dx(1, Text(\"a\")).opacity(.low) } }"))
    #expect(text.open.contains("Page"))
}

@Test func followsConditions() {
    #expect(
        body("#if DEBUG\nRow()\n#else\nText(\"é\")\n#endif")
            == "#if DEBUG\n__dx(0, Row())\n#else\n__dx(1, Text(\"é\"))\n#endif")
    #expect(
        body("switch kind {\ncase .a: Row()\ndefault: if on { Row() } else { Text(\"b\") }\n}")
            == "switch kind {\ncase .a: __dx(0, Row())\ndefault: if on { __dx(1, Row()) } else { __dx(2, Text(\"b\")) }\n}")
}

/// A wrap would change these types, or draw something where only a value is meant.
@Test(arguments: [
    #"struct Page { var title: Text { Text("a") } }"#,
    #"#Preview { Text("a") }"#,
    #"struct Page: View { var body: some View { Spacer(minLength: 4) } }"#,
    "struct Page: View { var body: some View { Gap() } }",
])
func leavesAlone(_ code: String) {
    #expect(rewritten(code).text == code)
}

@Test func leavesActionsAlone() {
    #expect(
        body("Button { Store.on = true; Task { go() } } label: { Row() }.onAppear { Task { go() } }")
            == "__dx(0, Button { Store.on = true; Task { go() } } label: { __dx(1, Row()) }.onAppear { Task { go() } })")
}

/// The frame of a site is the one that is painted: before a move, before clear space, and after a background.
@Test func wrapsWhatIsPainted() {
    #expect(body(#"Text("a").offset(x: 4)"#) == #"__dx(0, Text("a")).offset(x: 4)"#)
    #expect(body("Row().opacity(p)") == "__dx(0, Row()).__dxOpacity(p)")
    #expect(body("Row().pinned()") == "__dx(0, Row()).pinned()")
    #expect(body(#"Text("a").frame(width: 90)"#) == #"__dx(0, Text("a")).frame(width: 90)"#)
    #expect(body(#"Text("a").padding().background(.red)"#) == #"__dx(0, Text("a").padding().background(.red))"#)
}

/// Only what is sure to be painted may be counted as painted.
@Test func knowsClearParts() {
    // A button with its own content, in a frame that is larger.
    #expect(paints(#"Button { go() } label: { Row().frame(width: 90) }"#) == .part)
    #expect(paints(#"Button { go() } label: { Row() }.buttonStyle(.plain)"#) == Paint.none)
    #expect(paints(#"Button { go() } label: { Row() }.background(.red, in: Capsule())"#) == .rounded)
    // Other controls, and what is clear only at times.
    #expect(paints("Toggle(isOn: $on) { Row() }") == .part)
    #expect(paints(#"Button("a") { go() }.background(on ? Color.red : .clear)"#) == .whole)
    #expect(paints("Row().background(on ? Color.red : .clear)") == .part)
    #expect(paints("Color.red.opacity(amount)") == .part)
    #expect(paints("Row().background(tint)") == .part)
    #expect(paints(#"Text("a").modifier(Unseen())"#) == .part)
    #expect(paints("Row().background(on ? .red : Color.blue)") == .whole)
    #expect(paints(#"Label { Row() } icon: { Image("b") }"#) == .part)
    #expect(paints("Row().glassEffect()") == .rounded)
    #expect(paints("Rectangle().stroke(.red)") == .edge)
}

@Test func findsViewsGivenAsValues() {
    let empty = page(#"ContentUnavailableView("a", systemImage: "b", description: Text("c"))"#)
    #expect(empty.sites.map(\.callee) == ["ContentUnavailableView", "Text"])
    // The initializer needs a `Text`, which gets no record, so an answer there cannot be sure.
    #expect(empty.open == ["s0"])
    #expect(page(#"Card(icon: on ? Image("b") : other)"#).open == ["s0"])
    // The title of a button is the button.
    #expect(page(#"Button("a", action: go)"#).open == [])
    #expect(page(#"Row().overlay { on ? Image("b") : other }"#).open == ["s0", "over s0"])
    // What gives nothing back is an action, wherever it stands.
    let action = rewritten("struct Page: View { let go: () -> Void; var body: some View { Row { go() } } }")
    #expect(action.open == [] && action.sites.count == 1)

    let behind = page("Row().background(Circle().fill(.red))")
    #expect(behind.sites.map(\.callee) == ["Row", "Circle"])
    #expect(behind.sites.map(\.slot) == [.content, .background])
    // As a style, a color reaches under the safe area, which it would not as a view.
    #expect(body("Row().background(Color.red)") == "__dx(0, Row().background(Color.red))")
}

/// What a member of SwiftUI's own type draws has no site but where it is used.
@Test func namesMembersThatAreViews() {
    let site = rewritten("struct Page: View { let icon: Image; var body: some View { icon.resizable() } }").sites.first
    #expect(site?.callee == "Image")
    #expect(site?.isHelper == false)
    let helper = rewritten("struct Page: View { var body: some View { row }; var row: some View { Row() } }").sites.first
    #expect(helper?.isHelper == true)
}

@Test func knowsNothingOfViewsGivenToIt() {
    let row = "struct Row<Label: View>: View { let label: Label; var body: some View { label } }\n"
    let style = "struct Press: ButtonStyle { func makeBody(configuration: Configuration) -> some View { configuration.label } }"
    let sites = rewritten(row + "struct Tag: View { let label: Text; var body: some View { label } }\n" + style).sites
    #expect(sites.map(\.isHelper) == [true, false, true])
    let modifier = "struct Card: ViewModifier { func body(content: Content) -> some View { content.padding() } }"
    #expect(rewritten(modifier).sites.map(\.isStyle) == [true])
}
