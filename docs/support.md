---
title: NeuroVue Support
---

# NeuroVue Support

NeuroVue is a viewer for neuroimaging data on macOS, Windows, Linux, iPhone and
iPad. It is a research tool and is not intended for clinical diagnosis.

## Get help

Email [christopher.a.drake@gmail.com](mailto:christopher.a.drake@gmail.com), or
report a problem at
[github.com/cdrake/neurovue/issues](https://github.com/cdrake/neurovue/issues).
Include your device, OS version, NeuroVue version (About NeuroVue on a computer;
TestFlight or the App Store on iPhone and iPad) and the steps that cause the
problem. Don't attach identifiable patient data.

## Common questions

- **Which files open?** NIfTI, FreeSurfer, NRRD, AFNI, MetaImage, MRtrix,
  DSI Studio, BrainVoyager, ECAT7, NumPy and TIFF volumes, pictures, surfaces
  and their layers (curvature, thickness, annotations, labels), tracts, NeuroVue bundles (`.nvb`) and NiiVue documents (`.nvd`). The full
  list is in the app: Welcome → Every file type NeuroVue opens, or press `?`.
  DICOM opens too: choose the folder that holds it, and dcm2niix converts each
  series to NIfTI on your computer. iPhone and iPad have no folder picker, so
  there only a single DICOM file opens (all of an enhanced DICOM, one slice
  otherwise).
  FreeSurfer segmentations (`aseg.mgz`, `aparc+aseg.mgz`) show in FreeSurfer's
  colors, and the crosshair readout names the region.
  Microscopy slides (OME-Zarr or Deep Zoom `.dzi`) open from a URL on the
  Welcome screen.
- **Where are the controls listed?** Press `?`, or the keyboard button in the
  header.
- **Why won't a slide open offline?** Slides stream from their URL. A bundle
  saves the link and your work, not the image.
- **How do I remove stored files?** Welcome → Clear stored data….
- **How do I get files onto an iPad?** Use Files, AirDrop, or Send to iPad from
  NeuroVue on a Mac. On the iPad, choose Receive from a Mac first.
  Both screens show a 6-digit code; continue only if they match.
- **Send to iPad can't find my device.** Both devices must be on the same
  network, and NeuroVue needs Local Network access (Settings → Privacy &
  Security → Local Network).

[Privacy policy](privacy)
