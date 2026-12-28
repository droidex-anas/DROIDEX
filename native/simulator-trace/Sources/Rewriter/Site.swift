/// One view in the source, and what has to be known about it to tell what is at a point of the screen.
public struct Site: Codable, Sendable {
    public let id: Int
    public let file: String
    public let line: Int
    public let column: Int
    /// The line itself.
    public let text: String
    public let enclosingType: String
    public let callee: String
    public let slot: Slot
    public let hasContent: Bool
    public let paints: Paint
    /// Whether what is in it ends at its frame.
    public let clips: Bool
    public let hasZIndex: Bool
    /// The use of a member that returns a view, as `header`. It is in the tree for its place, and is never an answer.
    public let isHelper: Bool
    /// What a style or a modifier draws around any view that it is on, as `configuration.label.padding()`.
    public let isStyle: Bool
    /// Sites with the same scope can be compared by `order`: `s12` is inside site 12, and `m3:400` holds a member's
    /// own statements.
    public let scope: String
    /// Compared from the left. The higher one is drawn on top. Null when that is not known.
    public let order: [Int?]
}

/// What a view is to the one that its closure or argument was given to.
public enum Slot: String, Codable, Sendable { case content, background, overlay, presentation, other }

/// How much of its frame a view paints by itself, without what has a site of its own.
public enum Paint: String, Codable, Sendable {
    case none
    /// A line along the edge.
    case edge
    /// Something, but the rest of the frame may be clear.
    case part
    /// All but the corners.
    case rounded
    case whole
}

public struct Rewrite: Sendable {
    public let text: String
    public let sites: [Site]
    /// Where something may be drawn that has no site: `s12` in site 12, or by it if it is a helper, `over s12` too when
    /// that lies over what is in the site, and a type for the statements of its members.
    public let open: Set<String>
}
