import Foundation
import LocalAuthentication

// Only macOS handles authentication. Never evaluate the requested command.
guard CommandLine.arguments.count == 3 else { exit(1) }
let context = LAContext()
let number = CommandLine.arguments[1]
let tool = CommandLine.arguments[2]
context.localizedCancelTitle = "取消"
let reason = "仅批准 WeBotHub 本次操作 #\(number)（\(tool)）。请先在工作台核对编号和完整参数。"
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { exit(1) }
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, _ in
    exit(success ? 0 : 1)
}
dispatchMain()
