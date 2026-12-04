import SwiftUI

/// Conspectus colours, matching the website's light and dark themes (apps/web/src/styles.css).
enum Theme {
    static let bg = Color(light: 0xF3F4F1, dark: 0x0B0F15)
    static let panel = Color(light: 0xFFFFFF, dark: 0x121821)
    static let panel2 = Color(light: 0xECEEE9, dark: 0x19212C)
    static let text = Color(light: 0x141A22, dark: 0xE3E8EE)
    static let muted = Color(light: 0x4F5966, dark: 0x8B97A6)
    static let border = Color(light: 0xD9DCD5, dark: 0x243041)
    static let accent = Color(light: 0x0F766E, dark: 0x2CC4B4)
    static let accentInk = Color(light: 0xFFFFFF, dark: 0x04211E)
    static let device = Color(light: 0x2A78D6, dark: 0x3987E5)
    static let alert = Color(light: 0xE34948, dark: 0xE66767)
}

extension Color {
    /// A colour that follows the system appearance.
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

/// The main action button style (accent fill, full width).
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            // Disabled: muted text on a panel (still readable), rather than a faded accent with poor contrast.
            .foregroundStyle(isEnabled ? Theme.accentInk : Theme.text.opacity(0.8))
            .background(isEnabled ? Theme.accent.opacity(configuration.isPressed ? 0.8 : 1) : Theme.panel2, in: .rect(cornerRadius: 12))
    }
}
