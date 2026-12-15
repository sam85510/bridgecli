import AppKit
import UserNotifications

@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    var open: (@MainActor (Avatar) -> Void)?
    private var requesting = false
    private var pending: [SidebarEvent] = []

    @MainActor func install() {
        UNUserNotificationCenter.current().delegate = self
    }
    @MainActor func deliver(_ events: [SidebarEvent]) {
        guard !events.isEmpty else { return }
        pending += events
        guard !requesting else { return }
        requesting = true
        Task {
            defer { requesting = false; pending.removeAll() }
            do {
                let center = UNUserNotificationCenter.current()
                let status = await center.notificationSettings().authorizationStatus
                if status == .denied { return }
                if status == .notDetermined {
                    guard try await center.requestAuthorization(options:[.alert,.sound]) else { return }
                }
                pending.forEach(send)
            } catch { NSLog("通知權限詢問失敗 %@",error.localizedDescription) }
        }
    }
    private func send(_ event: SidebarEvent) {
        let content = UNMutableNotificationContent()
        content.title = event.avatar.title
        content.subtitle = event.kind.rawValue
        content.body = event.message
        content.sound = .default
        content.userInfo = event.avatar.destination.notificationInfo
        let request = UNNotificationRequest(identifier:UUID().uuidString,content:content,trigger:nil)
        UNUserNotificationCenter.current().add(request) { error in
            if let error { NSLog("本機通知失敗 %@",error.localizedDescription) }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner,.list,.sound])
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let content = response.notification.request.content
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let destination = Avatar.Destination(notificationInfo:content.userInfo) else { completionHandler(); return }
        let avatar = Avatar(destination:destination,title:content.title,status:"",time:0)
        DispatchQueue.main.async { [weak self] in
            self?.open?(avatar)
            completionHandler()
        }
    }
}
