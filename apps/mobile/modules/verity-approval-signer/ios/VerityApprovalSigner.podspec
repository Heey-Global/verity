Pod::Spec.new do |s|
  s.name = 'VerityApprovalSigner'
  s.version = '1.0.0'
  s.summary = 'Hardware-backed device signatures for the Verity Secret Safe'
  s.homepage = 'https://github.com/Heey-Global/verity'
  s.license = { :type => 'AGPL-3.0' }
  s.author = 'Verity'
  s.source = { :git => 'https://github.com/Heey-Global/verity.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
