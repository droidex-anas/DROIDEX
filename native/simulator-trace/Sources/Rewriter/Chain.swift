import SwiftSyntax

/// An expression as it is read: what makes a view, then the modifiers on it, from the inside out.
/// One with modifiers in `#if` is none: a wrap cannot close on the line of a directive, and what is in it may move.
struct Chain {
    /// One `.name(...)`.
    struct Link {
        let access: MemberAccessExprSyntax
        let call: FunctionCallExprSyntax?
        var name: String { access.declName.baseName.text }
    }

    let first: DeclReferenceExprSyntax
    /// The call that makes the view, as `VStack { }`.
    let maker: FunctionCallExprSyntax?
    let links: [Link]

    var isCapital: Bool { first.baseName.text.first?.isUppercase == true && first.baseName.text != "Self" }
    /// `row` for `row(a).padding()`, `self.row` and `list.row`.
    var member: String { path.last ?? first.baseName.text }
    /// `row(_:)` and a value named `row` are not the same.
    var isMemberCalled: Bool { maker != nil || first.baseName.text == "self" && links.first?.call != nil }
    /// Whether the member is one of this type's, or a name in scope.
    var isOwnMember: Bool { path.isEmpty || first.baseName.text == "self" && path.count == 1 }
    /// `SwiftUI.Text("a")` is a `Text`.
    var callee: String {
        guard first.baseName.text == "SwiftUI", let link = links.first else { return first.baseName.text }
        return link.name
    }
    var makesView: Bool { maker != nil || first.baseName.text == "SwiftUI" && links.first?.call != nil }

    /// Whether a closure given to it is drawn in it. The closure of a button with a title is its action.
    var hasContent: Bool {
        guard let maker else { return false }
        let isPressable = Names.pressable.contains(callee) || callee == "Picker"
        if isPressable, let first = maker.arguments.first, first.label == nil { return false }
        if callee == "Button" {
            return maker.additionalTrailingClosures.contains { $0.label.text == "label" }
                || maker.arguments.contains { ["label", "action"].contains($0.label?.text) }
        }
        return maker.trailingClosure != nil || maker.arguments.contains { $0.expression.is(ClosureExprSyntax.self) }
    }

    var path: [String] {
        if first.baseName.text == "self", let link = links.first { return [link.name] + accessed(after: 1) }
        return maker == nil ? accessed(after: 0) : []
    }
    private func accessed(after count: Int) -> [String] {
        links.dropFirst(count).prefix { $0.call == nil }.map(\.name)
    }

    init?(_ node: ExprSyntax) {
        var links: [Link] = []
        var call: FunctionCallExprSyntax?
        var at = node
        while true {
            if let node = at.as(FunctionCallExprSyntax.self) {
                call = node
                at = node.calledExpression
            } else if let node = at.as(MemberAccessExprSyntax.self) {
                guard let base = node.base else { return nil }
                links.append(Link(access: node, call: call))
                call = nil
                at = base
            } else if let node = at.as(GenericSpecializationExprSyntax.self) {
                at = node.expression
            } else if let node = at.as(DeclReferenceExprSyntax.self) {
                first = node
                maker = call
                self.links = links.reversed()
                return
            } else {
                return nil
            }
        }
    }
}

/// The name in `.plain`, `Rectangle()` and `.rect(cornerRadius: 4)`.
func baseName(_ node: ExprSyntax) -> String? {
    if let call = node.as(FunctionCallExprSyntax.self) { return baseName(call.calledExpression) }
    if let access = node.as(MemberAccessExprSyntax.self) { return access.declName.baseName.text }
    if let special = node.as(GenericSpecializationExprSyntax.self) { return baseName(special.expression) }
    return node.as(DeclReferenceExprSyntax.self)?.baseName.text
}

func isView(_ type: TypeSyntax) -> Bool {
    if let name = type.as(IdentifierTypeSyntax.self) { return name.name.text == "View" }
    if let member = type.as(MemberTypeSyntax.self) { return member.name.text == "View" }
    if let both = type.as(CompositionTypeSyntax.self) { return both.elements.contains { isView($0.type) } }
    return false
}

func isSomeView(_ type: TypeSyntax?) -> Bool {
    guard let some = type?.as(SomeOrAnyTypeSyntax.self), some.someOrAnySpecifier.text == "some" else { return false }
    return isView(some.constraint)
}

extension CodeBlockItemSyntax {
    var expression: ExprSyntax? {
        switch item {
        case .expr(let node): node
        case .stmt(let node):
            node.as(ExpressionStmtSyntax.self)?.expression ?? node.as(ReturnStmtSyntax.self)?.expression
        case .decl: nil
        }
    }
}
