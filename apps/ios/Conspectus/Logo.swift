import SwiftUI

/// The Conspectus mark (a survey reticle over a field of points), drawn from the same 32×32 geometry as
/// the website's Logo.tsx.
struct Logo: View {
    var size: CGFloat = 32

    var body: some View {
        Canvas { ctx, canvas in
            let s = canvas.width / 32
            func circle(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) -> Path {
                Path(ellipseIn: CGRect(x: (x - r) * s, y: (y - r) * s, width: 2 * r * s, height: 2 * r * s))
            }
            ctx.stroke(circle(16, 16, 13), with: .color(Theme.text.opacity(0.9)), lineWidth: 2 * s)
            ctx.stroke(circle(16, 16, 7), with: .color(Theme.text.opacity(0.55)), lineWidth: 1.5 * s)
            var ticks = Path()
            for (a, b) in [((16, 1), (16, 7)), ((16, 25), (16, 31)), ((1, 16), (7, 16)), ((25, 16), (31, 16))] {
                ticks.move(to: CGPoint(x: CGFloat(a.0) * s, y: CGFloat(a.1) * s))
                ticks.addLine(to: CGPoint(x: CGFloat(b.0) * s, y: CGFloat(b.1) * s))
            }
            ctx.stroke(ticks, with: .color(Theme.text), style: StrokeStyle(lineWidth: 2 * s, lineCap: .round))
            ctx.fill(circle(16, 16, 2.4), with: .color(Theme.accent))
            ctx.fill(circle(21.5, 10.5, 1.6), with: .color(Theme.accent.opacity(0.8)))
            ctx.fill(circle(10, 20.5, 1.3), with: .color(Theme.accent.opacity(0.6)))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

#Preview { Logo(size: 120).padding() }
