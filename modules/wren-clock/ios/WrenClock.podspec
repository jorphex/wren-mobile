Pod::Spec.new do |s|
  s.name           = 'WrenClock'
  s.version        = '0.1.0'
  s.summary        = 'Continuous elapsed time for Wren Mobile'
  s.author         = 'jorphex'
  s.homepage       = 'https://github.com/jorphex/wren-mobile'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/jorphex/wren-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
