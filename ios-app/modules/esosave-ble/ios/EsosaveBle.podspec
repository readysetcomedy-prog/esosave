Pod::Spec.new do |s|
  s.name           = 'EsosaveBle'
  s.version        = '1.0.0'
  s.summary        = 'The ESO Save app\'s link to the ESO Save board (Bluetooth)'
  s.description    = 'Finds the ESO Save board over Bluetooth and takes from it the transmission the monitor sent, so the Safari extension can put its vitals on the run.'
  s.author         = 'RuralMed EMS'
  s.homepage       = 'https://github.com/readysetcomedy-prog/esosave'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CoreBluetooth'
  s.source_files = '**/*.{h,m,swift}'
end
