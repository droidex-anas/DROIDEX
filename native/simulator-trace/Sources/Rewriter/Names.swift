/// What SwiftUI's own names mean for a view's frame and paint.
enum Names {
    /// These move or fade what is drawn, so the frame is read before them.
    static let moving: Set = [
        "offset", "scaleEffect", "rotationEffect", "position", "opacity", "hidden",
        "rotation3DEffect", "transformEffect", "visualEffect",
    ]
    /// These put clear space around a view, so its frame is read before them where that is possible.
    static let loosening: Set = [
        "frame", "padding", "safeAreaPadding", "scenePadding", "containerRelativeFrame",
    ]
    /// These draw on or cut off the frame they are given, so it is read after them.
    static let framing: Set = [
        "background", "overlay", "border", "glassEffect", "clipShape", "clipped", "cornerRadius", "mask",
    ]

    static let notViews: Set = ["ToolbarItem", "ToolbarItemGroup", "ToolbarSpacer", "Tab", "TabSection"]
    /// A modifier on the others of these lands on each child.
    static let unwrapped: Set = notViews.union(["ForEach", "Group", "Section", "EmptyView"])

    static let overlays: Set = ["overlay", "safeAreaInset", "safeAreaBar", "toolbar"]
    static let presentations: Set = ["sheet", "fullScreenCover", "popover", "inspector"]
    static let skippedClosures: Set = [
        "contextMenu", "swipeActions", "alert", "confirmationDialog", "mask", "task", "refreshable", "gesture",
        "highPriorityGesture", "simultaneousGesture", "accessibilityAction", "accessibilityAdjustableAction",
        "sensoryFeedback", "transaction", "transformEnvironment",
    ]

    static let layouts: Set = [
        "VStack", "HStack", "ZStack", "LazyVStack", "LazyHStack", "LazyVGrid", "LazyHGrid", "Grid", "GridRow",
        "Spacer", "ScrollView", "GeometryReader", "NavigationStack", "List", "Form", "TabView",
        "NavigationSplitView", "GlassEffectContainer", "TimelineView", "ViewThatFits", "ScrollViewReader",
    ]
    static let scrolling: Set = ["ScrollView", "List", "Form"]
    /// A color as a view or as a style. A wrap would make it a view, which ends at the safe area.
    static let styles: Set = [
        "Color", "LinearGradient", "RadialGradient", "AngularGradient", "EllipticalGradient", "MeshGradient",
        "Gradient", "AnyShapeStyle", "ImagePaint",
    ]
    static let roundedShapes: Set = [
        "Circle", "Capsule", "RoundedRectangle", "UnevenRoundedRectangle", "ConcentricRectangle",
        "ContainerRelativeShape",
    ]
    static let shapes: Set = roundedShapes.union(["Rectangle", "Ellipse"])
    /// These fill the frame they report, but for the gaps in letters and pictures.
    static let filled: Set = styles.union([
        "Text", "Image", "Label", "Rectangle", "Divider", "TextField", "SecureField", "TextEditor", "ProgressView",
        "AsyncImage",
    ])
    /// These draw what is in them, and a style that may be set anywhere decides whether they draw more.
    static let pressable: Set = ["Button", "NavigationLink", "Link", "Menu", "ShareLink"]
    static let controls: Set = [
        "Toggle", "Picker", "Slider", "Stepper", "DatePicker", "ColorPicker", "LabeledContent", "Gauge",
        "DisclosureGroup", "GroupBox", "ControlGroup", "ContentUnavailableView", "AnyView",
    ]
    static let views: Set = filled.union(shapes).union(pressable).union(controls).union(layouts).subtracting(styles)
}
