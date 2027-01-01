# The App's own native module on iOS. Its Swift is in two places: apple/, what the iOS App and
# the macOS desktop application share (packaging/macos links it), and ios/, this module's alone
# (its Expo registration, the Local Network check). Expo finds this podspec by
# expo-module.config.json's podspecPath.
# Its version is the App's: package.json, which scripts/maintenance/version.py writes from VERSION.
require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'AlphaAvatarTransport'
  s.version        = package['version']
  s.summary        = 'The AlphaAvatar App\'s HTTP transport to its Hosts on iOS'
  s.description    = 'URLSession (and Network.framework for direct routes judged by a pin, or observed), redirects never followed, certificates trusted by the system or by an SPKI pin, observing a Host identity, P-256 verification (CryptoKit)'
  s.license        = 'Apache-2.0'
  s.author         = 'AlphaAvatar project'
  s.homepage       = 'https://github.com/AlphaAvatar/AlphaAvatar'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/AlphaAvatar/AlphaAvatar.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = ['apple/**/*.swift', 'ios/**/*.swift']
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
