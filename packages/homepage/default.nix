{
  runCommand,
  design-system,
}:
runCommand "williscloud-homepage" { } ''
  install -d "$out/design-system"
  install -m644 ${./index.html} "$out/index.html"
  install -m644 ${./style.css} "$out/style.css"
  install -m644 ${./cloud.js} "$out/cloud.js"

  # Preserve the relative CSS imports and font licences.
  cp ${design-system}/foundations/{base,typography,colours,geometry,motion,roles,controls,layout}.css \
    ${design-system}/foundations/halftone.js "$out/design-system/"
  cp -R ${design-system}/foundations/fonts "$out/design-system/"
''
