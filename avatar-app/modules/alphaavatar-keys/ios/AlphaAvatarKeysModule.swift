import ExpoModulesCore
import UIKit

/// The App's hardware-keyboard keys on iOS: `KeyCommands`, the view what opens over a page (the
/// shared picker) is drawn in, answering a keyboard's arrows, Home, End, Return, Space and Escape
/// while it is active.
public final class AlphaAvatarKeysModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AlphaAvatarKeys")

    View(KeyCommandsView.self) {
      Events("onKey")

      Prop("active") { (view: KeyCommandsView, active: Bool) in
        view.active = active
      }
    }
  }
}

/// A view that answers a hardware keyboard's keys while `active`, each sent as the Web names it
/// (`ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, " ", `Escape`). Asked for first responder as
/// it becomes active (or is shown active), it gives way to whatever the system does with a key
/// first: a field of text holding the keyboard keeps its typing, its cursor's movement, Return and
/// an input method's composition (`wantsPriorityOverSystemBehavior` left false), and none is
/// taken from one that is being edited in it.
final class KeyCommandsView: ExpoView {
  /// Each key answered, by its input, as the Web names it.
  private static let keys: [(input: String, key: String)] = [
    (UIKeyCommand.inputUpArrow, "ArrowUp"),
    (UIKeyCommand.inputDownArrow, "ArrowDown"),
    (UIKeyCommand.inputHome, "Home"),
    (UIKeyCommand.inputEnd, "End"),
    ("\r", "Enter"),
    (" ", " "),
    (UIKeyCommand.inputEscape, "Escape"),
  ]

  let onKey = EventDispatcher()

  var active = false {
    didSet {
      guard active != oldValue else { return }
      if active {
        claim()
      } else if isFirstResponder {
        _ = resignFirstResponder()
      }
    }
  }

  override var canBecomeFirstResponder: Bool {
    active
  }

  override var keyCommands: [UIKeyCommand]? {
    guard active else { return nil }
    return Self.keys.map { one in
      let command = UIKeyCommand(input: one.input, modifierFlags: [], action: #selector(pressed(_:)))
      command.wantsPriorityOverSystemBehavior = false
      return command
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if active && window != nil {
      claim()
    }
  }

  /// First responder once drawn, unless a field of text in it holds the keyboard by then.
  private func claim() {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.active, self.window != nil, !Self.editing(in: self) else { return }
      _ = self.becomeFirstResponder()
    }
  }

  /// Whether a field of text under `view` is being edited.
  private static func editing(in view: UIView) -> Bool {
    if let field = view as? UITextInput, (field as? UIResponder)?.isFirstResponder == true {
      return true
    }
    return view.subviews.contains { editing(in: $0) }
  }

  @objc private func pressed(_ command: UIKeyCommand) {
    guard active, let input = command.input, let key = Self.keys.first(where: { $0.input == input })?.key else { return }
    onKey(["key": key])
  }
}
