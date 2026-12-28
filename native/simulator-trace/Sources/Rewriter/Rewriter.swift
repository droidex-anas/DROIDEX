import Foundation
import SwiftSyntax

/// Wraps every view of a file in `__dx(id, view)`. Text is only ever put in, never a line, so lines stay true.
/// `file` is what the sites are to say. `number` keeps the ids of one file apart from another's.
public func rewrite(_ tree: SourceFileSyntax, file: String, number: Int, in module: Module) -> Rewrite {
    let rewriter = Rewriter(tree, file: file, number: number, module: module)
    rewriter.walk(tree)
    return Rewrite(text: rewriter.edited(tree.description), sites: rewriter.sites, open: rewriter.open)
}

/// Where a statement stands: what it is to the view around it, and when it is drawn.
private struct Place {
    var slot: Slot
    var scope: String
    var order: [Int?]

    /// Behind, in and over the view that a closure belongs to.
    static func rank(_ slot: Slot) -> Int? {
        switch slot {
        case .background: 0
        case .content: 1
        case .overlay: 2
        case .presentation, .other: nil
        }
    }

    /// What is given to a call as `kind`. Of two backgrounds, the later one is further back.
    func given(as kind: Slot, slot: Slot, at offset: Int) -> Place {
        Place(slot: slot, scope: scope, order: order + [Self.rank(kind), kind == .background ? -offset : offset])
    }
    var unknown: Place { Place(slot: .other, scope: scope, order: order + [nil]) }
}

private final class Rewriter: TypeVisitor {
    private(set) var sites: [Site] = []
    private(set) var open = Set<String>()
    private var edits: [(offset: Int, removed: Int, text: String)] = []
    private let file: String
    private let number: Int
    private let module: Module
    private let painter: Painter
    private let lines: SourceLocationConverter

    init(_ tree: SourceFileSyntax, file: String, number: Int, module: Module) {
        self.file = file
        self.number = number
        self.module = module
        painter = Painter(module: module)
        lines = SourceLocationConverter(fileName: file, tree: tree)
        super.init(viewMode: .sourceAccurate)
    }

    func edited(_ source: String) -> String {
        var rest = Substring(source).utf8
        var text = ""
        var start = 0
        // Those at one place stay in the order they were made, so an outer wrap opens first.
        for (_, edit) in edits.enumerated().sorted(by: { ($0.element.offset, $0.offset) < ($1.element.offset, $1.offset) }) {
            text += String(Substring(rest.prefix(edit.offset - start))) + edit.text
            rest = rest.dropFirst(edit.offset - start + edit.removed)
            start = edit.offset + edit.removed
        }
        return text + String(Substring(rest))
    }

    // MARK: Which members are looked at

    override func visit(_ node: MacroExpansionDeclSyntax) -> SyntaxVisitorContinueKind { .skipChildren }
    override func visit(_ node: MacroExpansionExprSyntax) -> SyntaxVisitorContinueKind { .skipChildren }

    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind {
        guard let body = node.body, isSomeView(node.signature.returnClause?.type) else { return .visitChildren }
        member(body.statements)
        return .skipChildren
    }

    override func visit(_ node: VariableDeclSyntax) -> SyntaxVisitorContinueKind {
        guard node.bindings.count == 1, let binding = node.bindings.first, let block = binding.accessorBlock,
            isSomeView(binding.typeAnnotation?.type)
        else { return .visitChildren }
        switch block.accessors {
        case .getter(let items): member(items)
        case .accessors(let list):
            for accessor in list where accessor.accessorSpecifier.text == "get" {
                if let body = accessor.body { member(body.statements) }
            }
        }
        return .skipChildren
    }

    private func member(_ items: CodeBlockItemListSyntax) {
        statements(items, Place(slot: .content, scope: "m\(number):\(items.position.utf8Offset)", order: []))
    }

    // MARK: Statements

    private func statements(_ items: CodeBlockItemListSyntax, _ place: Place) {
        for item in items {
            switch item.item {
            case .expr(let node): expression(node, place)
            case .stmt(let node):
                if let node = item.expression {
                    expression(node, place)
                } else if let loop = node.as(ForStmtSyntax.self) {
                    statements(loop.body.statements, place)
                }
            case .decl(let node): declaration(node, place)
            }
        }
    }

    private func declaration(_ node: DeclSyntax, _ place: Place) {
        if let config = node.as(IfConfigDeclSyntax.self) {
            for clause in config.clauses {
                if case .statements(let items) = clause.elements { statements(items, place) }
            }
        } else if let variable = node.as(VariableDeclSyntax.self),
            variable.bindings.allSatisfy({ $0.accessorBlock == nil })
        {
            for case let value? in variable.bindings.map(\.initializer?.value) { closures(in: value, place.unknown) }
        } else {
            walk(node)
        }
    }

    private func expression(_ node: ExprSyntax, _ place: Place) {
        if let branch = node.as(IfExprSyntax.self) {
            statements(branch.body.statements, place)
            switch branch.elseBody {
            case .ifExpr(let next): expression(ExprSyntax(next), place)
            case .codeBlock(let block): statements(block.statements, place)
            case nil: break
            }
        } else if let choice = node.as(SwitchExprSyntax.self) {
            cases(choice.cases, place)
        } else if !assigns(node) {
            var here = place
            here.order.append(node.positionAfterSkippingLeadingTrivia.utf8Offset)
            if let chain = Chain(node) {
                view(chain, node, here)
            } else {
                sum(node, here)
            }
        }
    }

    private func cases(_ list: SwitchCaseListSyntax, _ place: Place) {
        for element in list {
            switch element {
            case .switchCase(let one): statements(one.statements, place)
            case .ifConfigDecl(let config):
                for clause in config.clauses {
                    if case .switchCases(let inner) = clause.elements { cases(inner, place) }
                }
            }
        }
    }

    private func assigns(_ node: ExprSyntax) -> Bool {
        guard let parts = node.as(SequenceExprSyntax.self) else { return false }
        return parts.elements.contains { part in
            if part.is(AssignmentExprSyntax.self) { return true }
            guard let sign = part.as(BinaryOperatorExprSyntax.self)?.operator.text else { return false }
            return sign.hasSuffix("=") && !["==", "!=", "<=", ">=", "===", "!=="].contains(sign)
        }
    }

    /// `Text("a") + Text("b")` is one view, named by its first part.
    private func sum(_ node: ExprSyntax, _ here: Place) {
        if let part = first(of: node), part.isCapital, !Names.unwrapped.contains(part.callee), !movesAtEnd(node) {
            wrap(part, node, links: [], end: node, here)
        } else {
            leaveOpen(here)
        }
        closures(in: node, here)
    }

    /// What a sum starts with, through parentheses and modifiers.
    private func first(of node: ExprSyntax) -> Chain? {
        if let sum = node.as(SequenceExprSyntax.self) { return sum.elements.first.flatMap(first) }
        if let group = node.as(TupleExprSyntax.self) {
            return group.elements.count == 1 ? group.elements.first.flatMap { first(of: $0.expression) } : nil
        }
        if let chain = Chain(node) { return chain }
        return modified(node).flatMap { first(of: $0.base) }
    }

    /// Its frame would be the one from before the move.
    private func movesAtEnd(_ node: ExprSyntax) -> Bool {
        guard let (name, base) = modified(node) else { return false }
        return Names.moving.contains(name) || movesAtEnd(base)
    }

    private func modified(_ node: ExprSyntax) -> (name: String, base: ExprSyntax)? {
        guard let access = node.as(FunctionCallExprSyntax.self)?.calledExpression.as(MemberAccessExprSyntax.self),
            let base = access.base
        else { return nil }
        return (access.declName.baseName.text, base)
    }

    // MARK: Views

    private func view(_ chain: Chain, _ node: ExprSyntax, _ here: Place) {
        let ends = ends(of: chain)
        if isWrapped(chain, bare: ends[0] == 0, here.slot) {
            var place = here
            var rest = chain.links[...]
            for end in ends.reversed() {
                closures(of: rest[end...], place)
                rest = rest[..<end]
                let part = end < chain.links.count ? chain.links[end].access.base ?? node : node
                let id = wrap(chain, node, links: rest, end: part, isOuter: end != ends[0], place)
                let start = here.order.last ?? nil
                place = Place(slot: .content, scope: "s\(id)", order: [Place.rank(.content), start])
                if end == ends[0] { closures(in: part, Place(slot: here.slot, scope: "s\(id)", order: [])) }
            }
        } else {
            let hasTitle = chain.callee == "Section" && chain.maker?.arguments.first.map { $0.label == nil } == true
            // What is painted on a group lies on each view in it.
            if hasTitle || chain.links.contains(where: covers) { leaveOpen(here) }
            closures(in: node, here)
        }
        if !Names.notViews.contains(chain.callee) { fade(chain) }
    }

    /// The numbers of modifiers after which a wrap closes, innermost first. The first one reads the view's own frame,
    /// as tight as it can. What paints after a move needs another around it.
    private func ends(of chain: Chain) -> [Int] {
        var ends: [Int] = []
        var start = 0
        while start <= chain.links.count {
            let next = chain.links.indices[start...].first { moves($0, in: chain) } ?? chain.links.count
            let run = chain.links[start..<next]
            if start == 0 {
                let framed = run.lastIndex { Names.framing.contains($0.name) }.map { $0 + 1 } ?? 0
                ends.append(run[framed...].firstIndex { Names.loosening.contains($0.name) } ?? next)
            } else if let last = run.lastIndex(where: covers) {
                ends.append(last + 1)
            }
            start = next + 1
        }
        return ends
    }

    private func covers(_ link: Chain.Link) -> Bool {
        link.call.flatMap { painter.covering(link.name, $0, in: type) } != nil
    }

    /// Fading a color gives a color, so it stays part of what is drawn until something has made it a view.
    /// A modifier of the module's own draws around the view it is on, and has sites for that.
    private func moves(_ index: Int, in chain: Chain) -> Bool {
        let link = chain.links[index]
        guard link.call != nil else { return false }
        if module.traces(link) { return true }
        // A view's own function of that name is only there before a wrap.
        guard Names.moving.contains(link.name), !module.hasFunction(link.name, in: chain.callee) else { return false }
        guard chain.callee == "Color", link.name == "opacity" else { return true }
        return chain.links[..<index].contains { $0.call != nil && $0.name != "opacity" && $0.name != "mix" }
    }

    private func isWrapped(_ chain: Chain, bare: Bool, _ slot: Slot) -> Bool {
        if chain.isCapital {
            // Any modifier on a spacer makes it stretch both ways, not only along its stack.
            return !Names.unwrapped.contains(chain.callee) && !(bare && module.spacers.contains(chain.callee))
        }
        guard chain.first.baseName.text.first?.isLowercase == true else { return chain.first.baseName.text == "Self" }
        let member = module.member(chain, in: type)
        if member == .action { return false }
        // A closure whose use is not known may give any value, as `{ item.name }` does.
        return slot != .other || chain.isOwnMember || ["label", "content"].contains(chain.member) || member != nil
    }

    @discardableResult
    private func wrap(
        _ chain: Chain, _ node: ExprSyntax, links: ArraySlice<Chain.Link>, end: ExprSyntax, isOuter: Bool = false,
        _ here: Place
    ) -> Int {
        let id = number << 16 | sites.count
        let start = node.positionAfterSkippingLeadingTrivia
        let place = lines.location(for: start)
        let view = view(of: chain)
        var paints = painter.paint(view, chain, links: links, in: type)
        if here.slot == .overlay, links.contains(where: isUntouchable) { paints = .none }
        let isHelper = view == nil && paints == .none
        // It may be given a view that is not traced, as the title of a button is to its style.
        if isHelper, module.member(chain, in: type) != .traced { open.insert("s\(id)") }
        sites.append(
            Site(
                id: id, file: file, line: place.line, column: place.column,
                text: lines.sourceLines[place.line - 1].trimmingCharacters(in: .whitespacesAndNewlines),
                enclosingType: type,
                callee: view ?? chain.member, slot: here.slot, hasContent: isOuter || view == nil || chain.hasContent,
                paints: paints, clips: painter.clips(chain.callee, links),
                hasZIndex: chain.links.contains { $0.name == "zIndex" }, isHelper: isHelper,
                isStyle: module.isStyled(chain, in: type), scope: here.scope, order: here.order + [1, 0]))
        edits.append((start.utf8Offset, 0, isHelper ? "__dx(via: \(id), " : "__dx(\(id), "))
        edits.append((end.endPositionBeforeTrailingTrivia.utf8Offset, 0, ")"))
        return id
    }

    /// The name of the view, or nil for a helper.
    private func view(of chain: Chain) -> String? {
        if chain.isCapital { return chain.callee }
        guard case .view(let name) = module.member(chain, in: type) else { return nil }
        return name
    }

    private func isUntouchable(_ link: Chain.Link) -> Bool {
        link.name == "allowsHitTesting" && link.call?.arguments.first?.expression.trimmedDescription == "false"
    }

    private func fade(_ chain: Chain) {
        for index in chain.links.indices where moves(index, in: chain) {
            guard let call = chain.links[index].call, call.trailingClosure == nil else { continue }
            let name = chain.links[index].access.declName.baseName
            let start = name.positionAfterSkippingLeadingTrivia.utf8Offset
            // It may be the app's own, and how much that shows is not known.
            if ["opacity", "hidden"].contains(name.text), module.hasFunction(name.text) {
                open.insert(type)
                continue
            }
            if name.text == "opacity", call.arguments.count == 1, call.arguments.first?.label == nil {
                edits.append((start, name.text.utf8.count, "__dxOpacity"))
            } else if name.text == "hidden", call.arguments.isEmpty {
                edits.append((start, name.text.utf8.count, "__dxHidden"))
            }
        }
    }

    private func leaveOpen(_ place: Place) {
        // Closures that give a value, as in `alignmentGuide`, draw nothing.
        if place.slot == .other { return }
        guard place.scope.hasPrefix("s") else {
            open.insert(type)
            return
        }
        open.insert(place.scope)
        if place.order.first == Place.rank(.overlay) { open.insert("over \(place.scope)") }
    }

    // MARK: What a call is given

    /// Finds the closures and views given to calls, at any depth.
    private func closures(in node: some SyntaxProtocol, _ place: Place) {
        if let call = node.as(FunctionCallExprSyntax.self) {
            closures(in: call.calledExpression, place)
            closures(of: call, place)
        } else if !node.is(ClosureExprSyntax.self), !node.is(MacroExpansionExprSyntax.self) {
            for child in node.children(viewMode: .sourceAccurate) { closures(in: child, place) }
        }
    }

    private func closures(of links: ArraySlice<Chain.Link>, _ place: Place) {
        for case let call? in links.map(\.call) { closures(of: call, place) }
    }

    /// The closures and views given to this one call. What it is called on is not looked at.
    private func closures(of call: FunctionCallExprSyntax, _ place: Place) {
        var given: [(label: String?, closure: ClosureExprSyntax)] = []
        for argument in call.arguments {
            if let closure = argument.expression.as(ClosureExprSyntax.self) {
                given.append((argument.label?.text, closure))
            } else if !value(argument, of: call, place) {
                closures(in: argument.expression, place.unknown)
            }
        }
        if let closure = call.trailingClosure { given.append((nil, closure)) }
        for more in call.additionalTrailingClosures { given.append((more.label.text, more.closure)) }
        guard let (kind, slot) = slot(of: call, in: place.slot) else { return }
        for (label, closure) in given where !isAction(call, label: label) {
            statements(closure.statements, place.given(as: kind, slot: slot, at: closure.position.utf8Offset))
        }
    }

    /// A view given as a value, as in `background(Circle())` and `Card(icon: Image("leaf"))`. `__dx` gives a value back
    /// as it is where the call needs its exact type. Then the view has no record, so what it is given to is open.
    private func value(_ argument: LabeledExprSyntax, of call: FunctionCallExprSyntax, _ place: Place) -> Bool {
        let node = argument.expression
        let offset = node.position.utf8Offset
        if let name = call.calledExpression.as(MemberAccessExprSyntax.self)?.declName.baseName.text,
            name == "background" || name == "overlay"
        {
            guard argument.label == nil, painter.isView(node, in: type), let (kind, slot) = hanging(name) else {
                return false
            }
            expression(node, place.given(as: kind, slot: slot, at: offset))
            return true
        }
        // The text in a field is the field.
        guard let name = maker(call), !["Text", "TextField", "SecureField"].contains(name),
            !Names.unwrapped.contains(name) || name == "Section", drawsView(node)
        else { return false }
        // A section takes any view.
        if name != "Section" { leaveOpen(place) }
        guard painter.isView(node, in: type) else { return false }
        expression(node, place.given(as: .content, slot: .content, at: offset))
        return true
    }

    private func drawsView(_ node: some SyntaxProtocol) -> Bool {
        if let name = node.as(DeclReferenceExprSyntax.self) {
            return Names.views.contains(name.baseName.text) || module.components.contains(name.baseName.text)
                || painter.isView(ExprSyntax(name), in: type)
        }
        if let access = node.as(MemberAccessExprSyntax.self) {
            return painter.isView(ExprSyntax(access), in: type) || access.base.map { drawsView($0) } == true
        }
        if node.is(ClosureExprSyntax.self) { return false }
        return node.children(viewMode: .sourceAccurate).contains { drawsView($0) }
    }

    /// `VStack` in `VStack { }`. Nil for a modifier.
    private func maker(_ call: FunctionCallExprSyntax) -> String? {
        guard let chain = Chain(call.calledExpression), chain.isCapital else { return nil }
        return chain.links.last.map { $0.name == chain.callee } ?? true ? chain.callee : nil
    }

    /// Nil when the closure is not looked inside.
    private func slot(of call: FunctionCallExprSyntax, in slot: Slot) -> (kind: Slot, slot: Slot)? {
        // Those that are not wrapped leave no record, so what is in them stands where they stand.
        if let name = maker(call) { return (.content, Names.unwrapped.contains(name) ? slot : .content) }
        return baseName(call.calledExpression).map(hanging) ?? (.other, .other)
    }

    private func hanging(_ name: String) -> (kind: Slot, slot: Slot)? {
        if Names.skippedClosures.contains(name) { return nil }
        if name.hasPrefix("on"), name.dropFirst(2).first?.isUppercase == true { return nil }
        if name == "background" { return (.background, .background) }
        if Names.overlays.contains(name) { return (.overlay, .overlay) }
        if Names.presentations.contains(name) { return (.presentation, .presentation) }
        return (.other, .other)
    }

    /// What a button does is not something on the screen.
    private func isAction(_ call: FunctionCallExprSyntax, label: String?) -> Bool {
        guard maker(call) == "Button" else { return label == "action" || label == "onDismiss" }
        if label == "label" { return false }
        return !(label == nil && call.arguments.contains { $0.label?.text == "action" })
    }
}
