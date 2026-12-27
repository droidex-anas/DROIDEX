import SwiftSyntax

/// Tells how much of its frame a view paints. Where the code does not settle that, it is a part.
struct Painter {
    let module: Module

    /// `view` is nil for a helper, whose own sites tell what it paints.
    func paint(_ view: String?, _ chain: Chain, links: ArraySlice<Chain.Link>, in type: String) -> Paint {
        var paint = view.map { own($0, chain, links) } ?? .none
        // In an extension of `View`, the first modifier can stand alone.
        if view == nil, let maker = chain.maker {
            paint = covering(chain.callee, maker, in: type) ?? paint
        }
        let fillsFrame = view.map { fills($0, links) } ?? false
        for link in links {
            guard let call = link.call else { continue }
            let isFull = paint == .rounded || paint == .whole
            switch link.name {
            case "border": if paint == .none { paint = .edge }
            case "mask": if paint != .none { paint = .part }
            // It is not a traced one, and may draw something or put clear space around the view.
            case "modifier": paint = .part
            case let name where module.untracedModifiers.contains(name): paint = .part
            case "cornerRadius": if isFull { paint = .rounded }
            case "clipShape":
                if isFull, let shape = call.arguments.first?.expression, corners(shape) != .whole {
                    paint = corners(shape)
                }
            case "fill", "foregroundStyle", "foregroundColor":
                if isFull, call.arguments.contains(where: { isUnsure($0.expression) }) { paint = .part }
            case let name where Names.loosening.contains(name):
                if isFull, !(name == "frame" && fillsFrame) { paint = .part }
            case let name:
                guard let cover = covering(name, call, in: type), !(cover == .part && isFull) else { continue }
                paint = cover
            }
        }
        return paint
    }

    /// What a modifier paints on the whole frame it is given. A view given to it has a site of its own.
    func covering(_ name: String, _ call: FunctionCallExprSyntax, in type: String) -> Paint? {
        let shape = call.arguments.first { $0.label?.text == "in" }?.expression
        if name == "glassEffect" {
            // `.identity` is no glass at all.
            let mayBeNone = call.arguments.first?.tokens(viewMode: .sourceAccurate).contains { $0.text == "identity" }
            return mayBeNone == true ? .part : shape.map(corners) ?? .rounded
        }
        guard name == "background" || name == "overlay", call.trailingClosure == nil,
            !call.arguments.contains(where: { $0.expression.is(ClosureExprSyntax.self) })
        else { return nil }
        if let style = call.arguments.first, style.label == nil {
            if isView(style.expression, in: type) || baseName(style.expression) == "clear" { return nil }
            if isUnsure(style.expression) { return .part }
        }
        return shape.map(corners) ?? .whole
    }

    func clips(_ view: String, _ links: ArraySlice<Chain.Link>) -> Bool {
        let names = Set(links.map(\.name))
        if Names.scrolling.contains(view), !names.contains("scrollClipDisabled") { return true }
        return !names.isDisjoint(with: ["clipShape", "clipped", "cornerRadius", "mask"])
    }

    /// Whether a value is a view, and not a color or another style.
    func isView(_ node: ExprSyntax, in type: String) -> Bool {
        guard let chain = Chain(node) else { return false }
        if chain.isCapital { return chain.makesView && !Names.styles.contains(chain.callee) }
        return switch module.member(chain, in: type) {
        case .traced: true
        case .view(let name): !Names.styles.contains(name)
        case .action, nil: false
        }
    }

    private func own(_ view: String, _ chain: Chain, _ links: ArraySlice<Chain.Link>) -> Paint {
        if module.components.contains(view) || Names.layouts.contains(view) { return .none }
        let names = Set(links.map(\.name))
        if view == "Color", chain.links.first?.name == "clear" { return .none }
        if Names.styles.contains(view) {
            if !chain.isCapital || mayBeClear(chain.maker) { return .part }
            return links.contains { mayBeClear($0.call) } ? .part : .whole
        }
        if Names.shapes.contains(view) {
            if view == "Ellipse" || !names.isDisjoint(with: ["trim", "rotation", "scale", "size", "path"]) { return .part }
            if !names.contains("fill"), !names.isDisjoint(with: ["stroke", "strokeBorder"]) { return .edge }
            return view == "Rectangle" ? .whole : .rounded
        }
        if Names.pressable.contains(view) { return pressable(chain) }
        // A label or a picture made of views has gaps between them.
        return Names.filled.contains(view) && !chain.hasContent ? .whole : .part
    }

    private func pressable(_ chain: Chain) -> Paint {
        let style = chain.links.last { $0.name == "buttonStyle" }?.call?.arguments.first?.expression
        switch style.flatMap(baseName) {
        case "bordered", "borderedProminent", "glass", "glassProminent": return .rounded
        case "plain", "borderless": return chain.hasContent ? .none : .whole
        default: return chain.hasContent ? .part : .whole
        }
    }

    private func fills(_ view: String, _ links: ArraySlice<Chain.Link>) -> Bool {
        if view == "Image" {
            let names = Set(links.map(\.name))
            return names.contains("resizable") && names.isDisjoint(with: ["scaledToFit", "aspectRatio"])
        }
        return Names.shapes.contains(view) || Names.styles.contains(view)
    }

    private func corners(_ shape: ExprSyntax) -> Paint {
        switch baseName(shape) {
        case "Rectangle": .whole
        case "rect": shape.is(FunctionCallExprSyntax.self) ? .rounded : .whole
        case "capsule", "circle", "buttonBorder": .rounded
        case let name?: Names.roundedShapes.contains(name) ? .rounded : .part
        case nil: .part
        }
    }

    /// Whether a style may be clear for all that this code says. `tint` can be any color, and so can
    /// `isOn ? tint : .red`.
    private func isUnsure(_ style: ExprSyntax) -> Bool {
        if mayBeClear(style) { return true }
        if let choice = style.as(SequenceExprSyntax.self) {
            return choice.elements.dropFirst().contains {
                isUnsure($0.as(UnresolvedTernaryExprSyntax.self)?.thenExpression ?? $0)
            }
        }
        return style.firstToken(viewMode: .sourceAccurate)?.text.first?.isLowercase == true
    }

    /// `isOn ? .red : .clear`, and `Color.red.opacity(amount)`.
    private func mayBeClear(_ node: (some SyntaxProtocol)?) -> Bool {
        guard let node else { return false }
        if let name = node.as(DeclReferenceExprSyntax.self), name.baseName.text == "clear" { return true }
        if let call = node.as(FunctionCallExprSyntax.self), baseName(call.calledExpression) == "opacity",
            let amount = call.arguments.first?.expression, (Double(amount.trimmedDescription) ?? 0) < 0.05
        {
            return true
        }
        return node.children(viewMode: .sourceAccurate).contains { mayBeClear($0) }
    }
}
