import { requireThat } from "./provider.js";
export const appId = "dev.agentdevices.Marker";
export function marker(word: string) {
  requireThat(/^[A-Za-z]{1,24}$/.test(word), "INVALID_WORD");
  return Buffer.from(`import UIKit
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let controller = UIViewController()
        let label = UILabel()
        label.text = "${word}"
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 44, weight: .semibold)
        label.adjustsFontSizeToFitWidth = true
        label.backgroundColor = .systemBackground
        controller.view = label
        window.rootViewController = controller
        window.makeKeyAndVisible()
        self.window = window
    }
}
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
`);
}
export function readMarker(data: Buffer) {
  const word = /label.text = "([a-zA-Z]{1,24})"/.exec(data.toString())?.[1];
  requireThat(word && marker(word).equals(data), "INVALID_SOURCE");
  return word;
}
