import SwiftUI
import UIKit
import CoreText

@main
struct OffsetApp: App {
    var body: some Scene {
        WindowGroup { Studio().preferredColorScheme(.dark) }
    }
}

extension Color {
    static let ink = Color(red: 0.055, green: 0.063, blue: 0.059)
    static let paper = Color(red: 1, green: 0.988, blue: 0.882)
    static let acid = Color(red: 0.039, green: 0.894, blue: 0.282)
    static let candy = Color(red: 0.996, green: 0.773, blue: 0.984)
    static let iris = Color(red: 0.616, green: 0.584, blue: 1)
}

enum Cut: String, CaseIterable, Codable {
    case wave = "Wave", echo = "Echo", twist = "Twist"
    var color: Color {
        switch self {
        case .wave: return .acid
        case .echo: return .candy
        case .twist: return .iris
        }
    }
    var number: String {
        switch self {
        case .wave: return "01"
        case .echo: return "02"
        case .twist: return "03"
        }
    }
}

struct Print: Identifiable, Codable, Equatable {
    var id = UUID()
    var word = initialWord
    var cut = Cut.wave
    var bend = 0.62
    var shift = 0.36
    var title: String { word.isEmpty ? "Offset" : word }
}

// All coordinates live in a 400 x 500 print. Fit the ink, not the font's line box.
struct Artwork: View {
    let print: Print
    let phase: Double

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 400, y: size.height / 500)
            context.fill(Path(CGRect(x: 0, y: 0, width: 400, height: 500)),
                         with: .color(print.cut.color))
            context.withCGContext { cg in
                let font = UIFont.systemFont(ofSize: 120, weight: .black, width: .condensed)
                let line = CTLineCreateWithAttributedString(NSAttributedString(
                    string: print.title.uppercased(), attributes: [.font: font, NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true]))
                let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
                guard bounds.width > 0, bounds.height > 0 else { return }
                func stamp(_ x: Double, _ y: Double, _ w: Double, _ h: Double,
                           _ angle: Double, _ color: Color) {
                    cg.saveGState()
                    cg.translateBy(x: x, y: y)
                    cg.rotate(by: angle)
                    cg.scaleBy(x: w / bounds.width, y: -h / bounds.height)
                    cg.translateBy(x: -bounds.midX, y: -bounds.midY)
                    cg.textMatrix = .identity
                    cg.textPosition = .zero
                    if color == .paper {
                        cg.setStrokeColor(UIColor(Color.ink).cgColor)
                        cg.setLineWidth(4)
                        cg.setTextDrawingMode(.fillStroke)
                    }
                    cg.setFillColor(UIColor(color).cgColor)
                    CTLineDraw(line, cg)
                    cg.restoreGState()
                }
                let t = phase * 2 * Double.pi
                let b = print.bend, s = print.shift
                cg.clip(to: CGRect(x: 0, y: 40, width: 400, height: 420))
                switch print.cut {
                case .wave:
                    // Moving boundaries keep adjacent rows interlocked even at maximum bend.
                    func edge(_ i: Double) -> Double {
                        250 + i * 73 + 44 * b * sin(i * 1.4 + t)
                    }
                    for row in -4...4 {
                        let i = Double(row)
                        let y0 = edge(i - 0.5), y1 = edge(i + 0.5)
                        stamp(200 + (row == 0 ? 12 : 64) * s * sin(i * 1.2 - t), (y0 + y1) / 2,
                              364, y1 - y0 - 5, 0, row == 0 ? .paper : .ink)
                    }
                case .echo:
                    for layer in (0...30).reversed() {
                        let z = Double(layer) / 30
                        let a = t - z * (1 + s * 3)
                        let r = (0.35 + b) * (35 + 95 * z)
                        stamp(200 + cos(a) * r * (0.44 + 0.56 * z), 250 + sin(a) * r,
                              308 - 110 * z, 124 - 50 * z, 0.2 * sin(a),
                              layer == 0 ? .paper : (layer % 3 == 0 ? .candy : .ink))
                    }
                case .twist:
                    for layer in (0...20).reversed() {
                        let z = Double(layer) / 20
                        let angle = (s - 0.5) * 1.7 + sin(t - z * 2.4) * (0.15 + b)
                        stamp(200, 250, 300 + 310 * z, 92 + 260 * z,
                              angle, layer == 0 ? .paper : (layer % 2 == 0 ? .iris : .ink))
                    }
                }
            }
            let label = Font.system(size: 12, weight: .bold, design: .monospaced)
            func tag(_ text: String, _ x: Double, _ y: Double, _ anchor: UnitPoint) {
                context.draw(Text(text).font(label).foregroundColor(.ink),
                             at: CGPoint(x: x, y: y), anchor: anchor)
            }
            tag("✳  O F F S E T", 16, 21, .leading)
            tag("NO. " + print.cut.number, 384, 21, .trailing)
            tag(print.cut.rawValue.uppercased() + "  /  04 S", 16, 479, .leading)
            tag("MOTION PRINT", 384, 479, .trailing)
        }
        .aspectRatio(0.8, contentMode: .fit)
        .clipped()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Poster " + print.title))
        .accessibilityValue(Text(print.cut.rawValue))
    }
}

struct Studio: View {
    @State private var draft = Print()
    @AppStorage("offset.gallery.v1") private var archive = Data()
    @State private var gallery = false
    @State private var share: Export?
    @State private var error = false
    @State private var running = true
    @State private var origin = Date()
    @State private var held = 0.0
    @FocusState private var editing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.dynamicTypeSize) private var typeSize

    private var prints: [Print] {
        (try? JSONDecoder().decode([Print].self, from: archive)) ?? []
    }
    private var saved: Bool { prints.contains(draft) }
    private var moving: Bool { running && !reduce && !gallery && share == nil }
    private func phase(_ date: Date) -> Double {
        moving ? held + date.timeIntervalSince(origin) / 4 : held
    }
    private func pause() {
        held = phase(Date()).truncatingRemainder(dividingBy: 1)
        origin = Date()
        running.toggle()
    }
    private func save() {
        var copy = draft
        copy.id = UUID()
        do {
            archive = try JSONEncoder().encode([copy] + prints)
            draft = copy
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        } catch { self.error = true }
    }
    @MainActor private func export() {
        let renderer = ImageRenderer(content: Artwork(print: draft, phase: phase(Date()))
            .frame(width: 400, height: 500))
        renderer.scale = 4
        guard let data = renderer.uiImage?.pngData() else { error = true; return }
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("Offset-" + UUID().uuidString + ".png")
        do {
            try data.write(to: url, options: .atomic)
            share = Export(url: url)
        } catch { self.error = true }
    }

    var body: some View {
        GeometryReader { geo in
            let height = max(245, min((geo.size.width - 40) * 1.25, geo.size.height - 306))
            ScrollView {
                VStack(spacing: 16) {
                    HStack {
                        Text("Offset").font(.largeTitle.weight(.black)).tracking(-1.6)
                        Spacer()
                        Button { editing = false; gallery = true } label: {
                            Label("Gallery", systemImage: "square.grid.2x2").font(.headline)
                                .frame(minHeight: 44)
                        }
                    }
                    TimelineView(.animation(minimumInterval: 1 / 30, paused: !moving)) { clock in
                        Artwork(print: draft, phase: phase(clock.date))
                    }
                    .frame(width: height * 0.8, height: height)
                    .contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                        editing = false
                        draft.shift = min(1, max(0, value.location.x / (height * 0.8)))
                        draft.bend = min(1, max(0, 1 - value.location.y / height))
                    })
                    .accessibilityAdjustableAction { direction in
                        draft.bend = min(1, max(0, draft.bend + (direction == .increment ? 0.1 : -0.1)))
                    }
                    HStack {
                        Image(systemName: "hand.draw")
                        Text("Drag the print to bend it")
                        Spacer()
                        if reduce {
                            Text("Still")
                        } else {
                            Button(action: pause) {
                                Image(systemName: running ? "pause.fill" : "play.fill")
                                    .frame(width: 44, height: 44)
                            }.accessibilityLabel(running ? "Pause" : "Play")
                        }
                    }.font(.subheadline).foregroundColor(.paper.opacity(0.8)).frame(minHeight: 44)
                    HStack {
                        TextField("Type a word", text: $draft.word)
                            .accessibilityLabel("Your word")
                            .focused($editing).submitLabel(.done).autocorrectionDisabled()
                            .onChange(of: draft.word) { value in
                                let text = String(value.filter { $0.isLetter || $0.isNumber }.prefix(24))
                                if value != text { draft.word = text }
                            }
                        Button { draft.word = ""; editing = true } label: {
                            Image(systemName: "xmark.circle.fill").font(.title3)
                                .frame(width: 44, height: 44)
                        }.accessibilityLabel("Clear word")
                    }
                    .font(.title.bold()).padding(.leading, 14).padding(.vertical, 4)
                    .background(Color.white.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))
                    let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
                    layout {
                        ForEach(Cut.allCases, id: \.self) { cut in
                            Button {
                                editing = false
                                withAnimation(reduce ? nil : .easeInOut(duration: 0.22)) { draft.cut = cut }
                                UISelectionFeedbackGenerator().selectionChanged()
                            } label: {
                                Text(cut.rawValue).font(.headline)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(draft.cut == cut ? cut.color : .clear, in: Capsule())
                                    .overlay(Capsule().stroke(cut.color, lineWidth: 1))
                                    .foregroundColor(draft.cut == cut ? .ink : cut.color)
                            }.accessibilityAddTraits(draft.cut == cut ? .isSelected : [])
                        }
                    }
                    layout {
                        Button { editing = false; save() } label: {
                            Label(saved ? "Saved" : "Save", systemImage: saved ? "checkmark" : "plus")
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(Color.paper, in: Capsule()).foregroundColor(.ink)
                        }.disabled(saved || draft.word.isEmpty)
                        Button { editing = false; export() } label: {
                            Label("Export", systemImage: "square.and.arrow.up")
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .overlay(Capsule().stroke(Color.paper))
                        }.disabled(draft.word.isEmpty).accessibilityHint("Share a PNG of this frame")
                    }.font(.headline)
                }.padding(.horizontal, 20).padding(.bottom, 16)
            }.scrollDismissesKeyboard(.interactively)
        }
        .background(Color.ink.ignoresSafeArea())
        .foregroundColor(.paper).tint(.acid).buttonStyle(.plain)
        .sheet(isPresented: $gallery) {
            NavigationStack {
                ScrollView {
                    if prints.isEmpty {
                        Text("Save a print to see it here.").padding(.top, 64)
                    }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 145))], spacing: 18) {
                        ForEach(prints) { item in
                            Button {
                                draft = item
                                gallery = false
                                UISelectionFeedbackGenerator().selectionChanged()
                            } label: {
                                VStack(alignment: .leading) {
                                    Artwork(print: item, phase: 0)
                                    Text(item.title).font(.headline).lineLimit(1)
                                    Text(item.cut.rawValue).font(.caption).foregroundColor(item.cut.color)
                                }
                            }.accessibilityLabel("Open " + item.title + ", " + item.cut.rawValue)
                        }
                    }.padding()
                }.background(Color.ink).navigationTitle("Gallery")
                    .toolbar { Button("Done") { gallery = false } }
            }.preferredColorScheme(.dark)
        }
        .sheet(item: $share) { item in
            ShareSheet(url: item.url).onDisappear { try? FileManager.default.removeItem(at: item.url) }
        }
        .alert("Couldn’t write the print", isPresented: $error) { Button("OK") {} }
    }
}

struct Export: Identifiable {
    let url: URL
    var id: URL { url }
}

struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
