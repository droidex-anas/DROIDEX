import SwiftSyntax

/// What has to be known about all views of a module before one of its files is rewritten.
public struct Module: Sendable {
    /// Every struct in a traced file that conforms to `View`. A component adds no paint of its own.
    public private(set) var components = Set<String>()
    /// Components whose body can be more than one view.
    public private(set) var several = Set<String>()
    /// Components whose body is a bare spacer. They stretch like one, so they are left alone too.
    private(set) var spacers: Set = ["Spacer"]
    /// Members of `View` that return some view.
    private var modifiers = Set<String>()
    /// Those in untraced files. Nothing tells what they do to the view they are on.
    private(set) var untracedModifiers = Set<String>()
    /// Structs in traced files that conform to `ViewModifier`.
    private var modifierTypes = Set<String>()
    /// By the name, with `()` for a function, and then by the type it is in.
    private var members: [String: [String: Member]] = [:]
    /// The types that declare a function, by its name.
    private var functions: [String: Set<String>] = [:]

    enum Member: Equatable {
        /// It returns some view, so what it draws has sites.
        case traced
        /// It is one of SwiftUI's own views, as `let icon: Image`. What it draws has no site but where it is used.
        case view(String)
        /// It gives nothing back, as an action does.
        case action
    }

    /// `untraced` files are compiled as they are, so what the views in them draw has no site.
    public init(_ traced: [SourceFileSyntax], untraced: [SourceFileSyntax] = []) {
        var bodies: [String: CodeBlockItemListSyntax] = [:]
        for (index, tree) in (traced + untraced).enumerated() {
            let finder = Finder(viewMode: .sourceAccurate)
            finder.walk(tree)
            if index < traced.count {
                components.formUnion(finder.components)
                modifierTypes.formUnion(finder.modifierTypes)
            } else {
                untracedModifiers.formUnion(modifiers(in: finder.members))
                finder.members = finder.members.mapValues { $0.filter { $1 != .traced } }
            }
            members.merge(finder.members) { $0.merging($1) { first, _ in first } }
            functions.merge(finder.functions) { $0.union($1) }
            // Two of one name, in different types: neither can be trusted.
            bodies.merge(finder.bodies) { _, _ in CodeBlockItemListSyntax([]) }
        }
        modifiers = modifiers(in: members)
        for (name, body) in bodies {
            if body.count == 1, let chain = body.first?.expression.flatMap(Chain.init),
                chain.callee == "Spacer", chain.links.isEmpty
            {
                spacers.insert(name)
            }
            if views(in: body) > 1 { several.insert(name) }
        }
    }

    /// The code of this module can use what another one makes public.
    public mutating func use(_ other: Module) {
        spacers.formUnion(other.spacers)
        modifiers.formUnion(other.modifiers)
        untracedModifiers.formUnion(other.untracedModifiers)
        modifierTypes.formUnion(other.modifierTypes)
        functions.merge(other.functions) { $0.union($1) }
    }

    /// Whether what a modifier draws around its view has sites, because it is written in a traced file.
    func traces(_ link: Chain.Link) -> Bool {
        guard link.name == "modifier" else { return modifiers.contains(link.name) }
        return link.call?.arguments.first.flatMap { baseName($0.expression) }.map(modifierTypes.contains) == true
    }

    func hasFunction(_ name: String) -> Bool { functions[name] != nil }
    func hasFunction(_ name: String, in type: String) -> Bool { functions[name]?.contains(type) == true }

    /// Whether it is what a style or a modifier is given to draw: `configuration.label` or `content`.
    func isStyled(_ chain: Chain, in type: String) -> Bool {
        let name = chain.first.baseName.text
        if chain.path.isEmpty { return name == "content" && chain.maker == nil && modifierTypes.contains(type) }
        return name == "configuration"
    }

    /// What a member or a local name stands for, where the code of `type` uses it.
    func member(_ chain: Chain, in type: String) -> Member? {
        let name = chain.member + (chain.isMemberCalled ? "()" : "")
        guard !isStyled(chain, in: type), let types = members[name] else { return nil }
        if chain.isOwnMember { return types[type] ?? types["View"] }
        return types.filter { $1 != .action }.min { $0.key < $1.key }?.value ?? .action
    }

    private func modifiers(in members: [String: [String: Member]]) -> Set<String> {
        Set(members.compactMap { $1["View"] == .traced && $0.hasSuffix("()") ? String($0.dropLast(2)) : nil })
    }

    /// The most views a builder can plainly make at once. What it cannot see counts as one.
    private func views(in items: CodeBlockItemListSyntax) -> Int {
        items.reduce(0) { sum, item in item.expression.map { sum + views(in: $0) } ?? sum }
    }

    private func views(in node: ExprSyntax) -> Int {
        if let branch = node.as(IfExprSyntax.self) {
            let first = views(in: branch.body.statements)
            return switch branch.elseBody {
            case .ifExpr(let next): max(first, views(in: ExprSyntax(next)))
            case .codeBlock(let block): max(first, views(in: block.statements))
            case nil: first
            }
        }
        if let choice = node.as(SwitchExprSyntax.self) {
            return choice.cases.compactMap { $0.as(SwitchCaseSyntax.self).map { views(in: $0.statements) } }.max() ?? 0
        }
        guard let chain = Chain(node) else { return 1 }
        if chain.callee == "ForEach" { return 2 }
        if ["Group", "Section"].contains(chain.callee), let content = chain.maker?.trailingClosure {
            return views(in: content.statements)
        }
        return 1
    }
}

private final class Finder: TypeVisitor {
    var components = Set<String>()
    var modifierTypes = Set<String>()
    var bodies: [String: CodeBlockItemListSyntax] = [:]
    var members: [String: [String: Module.Member]] = [:]
    var functions: [String: Set<String>] = [:]

    override func visit(_ node: StructDeclSyntax) -> SyntaxVisitorContinueKind {
        let parents = node.inheritanceClause?.inheritedTypes.map(\.type) ?? []
        if parents.contains(where: { $0.trimmedDescription.hasSuffix("ViewModifier") }) {
            modifierTypes.insert(node.name.text)
        }
        guard parents.contains(where: isView) else { return super.visit(node) }
        components.insert(node.name.text)
        for member in node.memberBlock.members {
            guard let binding = member.decl.as(VariableDeclSyntax.self)?.bindings.first,
                binding.pattern.trimmedDescription == "body", case .getter(let body) = binding.accessorBlock?.accessors
            else { continue }
            bodies[node.name.text] = bodies[node.name.text] == nil ? body : CodeBlockItemListSyntax([])
        }
        return super.visit(node)
    }

    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind {
        functions[node.name.text, default: []].insert(type)
        if let result = node.signature.returnClause?.type {
            found(node.name.text + "()", result)
        } else {
            members[node.name.text + "()", default: [:]][type] = .action
        }
        return .visitChildren
    }
    override func visit(_ node: FunctionParameterSyntax) -> SyntaxVisitorContinueKind {
        found((node.secondName ?? node.firstName).text, node.type)
        return .visitChildren
    }
    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        let name = node.pattern.trimmedDescription
        if let type = node.typeAnnotation?.type {
            found(name, type)
        } else if let chain = node.initializer.flatMap({ Chain($0.value) }), chain.makesView {
            found(name, chain.callee)
        }
        return .visitChildren
    }

    private func found(_ name: String, _ type: TypeSyntax) {
        let type = type.as(OptionalTypeSyntax.self)?.wrappedType ?? type
        if let action = function(type), ["Void", "()"].contains(action.returnClause.type.trimmedDescription) {
            members[name + "()", default: [:]][self.type] = .action
        } else if isSomeView(type) {
            members[name, default: [:]][self.type] = .traced
        } else if let type = type.as(MemberTypeSyntax.self) {
            found(name, type.name.text)
        } else if let type = type.as(IdentifierTypeSyntax.self), !isParameter(type) {
            found(name, type.name.text)
        }
    }
    /// `Label` in `struct Row<Label: View>` is any view, and not SwiftUI's own label.
    private func isParameter(_ type: IdentifierTypeSyntax) -> Bool {
        sequence(first: Syntax(type), next: \.parent).contains { node in
            let parameters = node.asProtocol((any WithGenericParametersSyntax).self)?.genericParameterClause?.parameters
            return parameters?.contains { $0.name.text == type.name.text } == true
        }
    }
    /// What `@escaping (Int) -> Void` and `(() -> Void)?` are about.
    private func function(_ type: TypeSyntax) -> FunctionTypeSyntax? {
        if let type = type.as(AttributedTypeSyntax.self) { return function(type.baseType) }
        if let group = type.as(TupleTypeSyntax.self), group.elements.count == 1, let only = group.elements.first {
            return function(only.type)
        }
        return type.as(FunctionTypeSyntax.self)
    }
    private func found(_ name: String, _ view: String) {
        guard Names.filled.contains(view) || Names.shapes.contains(view) else { return }
        members[name, default: [:]][type] = .view(view)
    }
}
