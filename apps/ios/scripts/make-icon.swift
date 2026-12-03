// Renders the 1024×1024 App Store icon from the same geometry as apps/web/public/icons/maskable.svg.
// Run: swift scripts/make-icon.swift Conspectus/Assets.xcassets/AppIcon.appiconset/AppIcon.png
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let out = CommandLine.arguments[1]
let size = 1024.0
// Opaque (no alpha channel): App Store icons must not have transparency.
let ctx = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
func rgb(_ h: UInt32, _ a: CGFloat = 1) -> CGColor { CGColor(red: CGFloat(h >> 16 & 255) / 255, green: CGFloat(h >> 8 & 255) / 255, blue: CGFloat(h & 255) / 255, alpha: a) }
ctx.setFillColor(rgb(0x0B1220)); ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
// SVG: translate(136 136) scale(7.5) in a 512 box → ×2 for 1024; flip y for CoreGraphics.
let k = 15.0, o = 272.0
func p(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: o + x * k, y: size - (o + y * k)) }
func circle(_ x: Double, _ y: Double, _ r: Double) -> CGRect { let c = p(x, y); return CGRect(x: c.x - r * k, y: c.y - r * k, width: 2 * r * k, height: 2 * r * k) }
ctx.setLineCap(.round)
ctx.setStrokeColor(rgb(0xE6EDF7, 0.9)); ctx.setLineWidth(2 * k); ctx.strokeEllipse(in: circle(16, 16, 13))
ctx.setStrokeColor(rgb(0xE6EDF7, 0.55)); ctx.setLineWidth(1.5 * k); ctx.strokeEllipse(in: circle(16, 16, 7))
ctx.setStrokeColor(rgb(0xE6EDF7)); ctx.setLineWidth(2 * k)
for (a, b) in [((16.0, 1.0), (16.0, 7.0)), ((16, 25), (16, 31)), ((1, 16), (7, 16)), ((25, 16), (31, 16))] {
  ctx.move(to: p(a.0, a.1)); ctx.addLine(to: p(b.0, b.1)); ctx.strokePath()
}
ctx.setFillColor(rgb(0x2DD4BF)); ctx.fillEllipse(in: circle(16, 16, 2.4))
ctx.setFillColor(rgb(0x2DD4BF, 0.8)); ctx.fillEllipse(in: circle(21.5, 10.5, 1.6))
ctx.setFillColor(rgb(0x2DD4BF, 0.6)); ctx.fillEllipse(in: circle(10, 20.5, 1.3))
let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
precondition(CGImageDestinationFinalize(dest))
