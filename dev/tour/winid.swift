// Prints "x,y,w,h" of the running app's window, for `screencapture -R`. Autoruns keep the
// window always on top (a floating layer, which `screencapture -l` can't capture), so
// its screen rectangle shows exactly the app.
import CoreGraphics
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for w in list where (w["kCGWindowOwnerName"] as? String) == "threshold-sql" {
  guard let b = w["kCGWindowBounds"] as? [String: Double], let h = b["Height"], h > 100 else { continue }
  print("\(Int(b["X"]!)),\(Int(b["Y"]!)),\(Int(b["Width"]!)),\(Int(h))")
  break
}
