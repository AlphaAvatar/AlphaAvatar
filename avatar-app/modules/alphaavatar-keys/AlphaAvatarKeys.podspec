# The App's hardware-keyboard keys on iOS (ios/): a view that answers a keyboard's arrows, Home,
# End, Return, Space and Escape for what opens over a page. Expo finds this podspec by
# expo-module.config.json's podspecPath.
# Its version is the App's: package.json, which scripts/maintenance/version.py writes from VERSION.
require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'AlphaAvatarKeys'
  s.version        = package['version']
  s.summary        = 'The AlphaAvatar App\'s hardware-keyboard keys on iOS'
  s.description    = 'A view answering a hardware keyboard\'s arrows, Home, End, Return, Space and Escape (UIKeyCommand), giving way to text input, cursor movement and input methods'
  s.license        = 'Apache-2.0'
  s.author         = 'AlphaAvatar project'
  s.homepage       = 'https://github.com/AlphaAvatar/AlphaAvatar'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/AlphaAvatar/AlphaAvatar.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = ['ios/**/*.swift']
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
