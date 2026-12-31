import { uiMaterial } from '@kit.ArkUI';

// Shared material presets follow the system's device performance and light-sense settings.
export const IMMERSIVE_CONTROL_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  interactive: true,
  lightEffect: {}
});

// Inline controls share a surface with their neighbours. A material shadow
// would be clipped by the preset scroller or stack between adjacent rows.
export const IMMERSIVE_INLINE_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  materialColor: 'rgba(128,128,136,0.10)',
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_INLINE_SELECTED_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  materialColor: 'rgba(179,74,113,0.90)',
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_MENU_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THICK
});

export const IMMERSIVE_DIALOG_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THICK
});

export const IMMERSIVE_SHEET_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THICK
});

export const IMMERSIVE_SEARCH_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_SEARCH_FIELD_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_TOOLBAR_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true
});

export const IMMERSIVE_READER_TOP_INFO_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  applyShadow: false
});

// The progress capsule sits in a short TabBar that clips material shadows.
// A light tint keeps its edge visible over white manga pages.
export const IMMERSIVE_READER_NOTICE_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  materialColor: 'rgba(128,128,136,0.10)',
  colorInvert: true,
  applyShadow: false,
  lightEffect: {}
});

export const IMMERSIVE_READER_RETRY_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  materialColor: 'rgba(181,71,8,0.45)',
  colorInvert: true,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_SEGMENT_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_DOWNLOAD_SEGMENT_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_RANKING_SEGMENT_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.THIN,
  colorInvert: true,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_RANKING_CONTROL_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  materialColor: Color.Transparent,
  applyShadow: false,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_SELECTED_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  materialColor: 'rgba(179,74,113,0.86)',
  colorInvert: true,
  interactive: true,
  lightEffect: {}
});

export const IMMERSIVE_SEARCH_CHIP_SELECTED_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.ULTRA_THIN,
  materialColor: 'rgba(179,74,113,0.86)',
  applyShadow: false,
  colorInvert: true,
  interactive: true,
  lightEffect: {}
});
