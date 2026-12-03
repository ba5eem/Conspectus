import Testing
import UIKit
@testable import Conspectus

@Suite("App shell")
struct AppTests {
    @Test @MainActor func themeFollowsAppearance() {
        let light = UIColor(Theme.accent).resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        let dark = UIColor(Theme.accent).resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        #expect(light != dark)
    }
}
