import { createModal, type Modal } from '../ui/modal';
import type { CaptionStyle } from './caption-style';
import {
  applyCaptionStyle,
  CAPTION_BACKGROUND_COLORS,
  CAPTION_FONT_PRESETS,
  CAPTION_FONT_SCALES,
  CAPTION_TEXT_COLORS,
  DEFAULT_CAPTION_STYLE,
  resolveCaptionFontScale,
  type CaptionFontPreset
} from './caption-style';
import { mountPlayerUi } from '../player-ui-root';

type Translate = (key: string, substitutions?: string | string[]) => string;

/**
 * Mounts the caption-style dialog and reports each user change through `onChange`: only the fields it changed,
 * since the style it opened with may be older than one saved elsewhere since. A slider shows each step at once
 * and is saved when released (`save`), or when the dialog closes first.
 * The returned promise resolves after the dialog is dismissed or the optional signal aborts.
 */
export async function openCaptionOptionsDialog(options: {
  t: Translate;
  style: CaptionStyle;
  onChange: (changes: Partial<CaptionStyle>, save: boolean) => void;
  decorate?: (overlay: HTMLElement) => void;
  /** Receives focus when the user dismisses the dialog; not when the signal aborts. */
  returnFocus?: HTMLElement;
  signal?: AbortSignal;
}): Promise<void> {
  const current = { ...options.style };

  let modal: Modal | undefined;

  const form = document.createElement('div');
  form.className = 'theater-caption-options';

  const preview = document.createElement('div');
  preview.className = 'theater-caption-options-preview';
  const previewText = document.createElement('div');
  previewText.className = 'theater-caption-overlay-text';
  previewText.textContent = options.t('subtitlePreviewSample');
  preview.appendChild(previewText);
  const paintPreview = (): void => {
    applyCaptionStyle(preview, current);
  };
  paintPreview();

  /** Slider steps shown but not saved yet. */
  let unsaved: Partial<CaptionStyle> = {};
  const commit = (changes: Partial<CaptionStyle>, save = true): void => {
    if (!modal?.isOpen) return;
    Object.assign(current, changes);
    paintPreview();
    unsaved = save ? {} : { ...unsaved, ...changes };
    options.onChange(changes, save);
  };

  const renderOptions = (): void => {
    form.replaceChildren(preview);
    form.appendChild(fontPresetRow(options.t('subtitleFont'), current.fontPreset, (fontPreset) => commit({ fontPreset })));
    form.appendChild(paletteRow({
      label: options.t('subtitleTextColor'),
      opacityLabel: options.t('subtitleOpacity'),
      value: current.textColor,
      opacity: current.textOpacity,
      colors: CAPTION_TEXT_COLORS,
      onColorChange: (textColor) => commit({ textColor }),
      onOpacityChange: (textOpacity, save) => commit({ textOpacity }, save)
    }));
    form.appendChild(captionSizeRow(options.t('subtitleSize'), current.fontScale, (fontScale, save) => commit({ fontScale }, save)));
    form.appendChild(shadowRow(
      options.t('subtitleDropShadow'),
      options.t('subtitleOpacity'),
      current.dropShadow,
      current.shadowOpacity,
      (dropShadow) => commit({ dropShadow }),
      (shadowOpacity, save) => commit({ shadowOpacity }, save)
    ));
    form.appendChild(paletteRow({
      label: options.t('subtitleBackground'),
      opacityLabel: options.t('subtitleOpacity'),
      value: current.backgroundColor,
      opacity: current.backgroundOpacity,
      colors: CAPTION_BACKGROUND_COLORS,
      compact: true,
      onColorChange: (backgroundColor) => commit({ backgroundColor }),
      onOpacityChange: (backgroundOpacity, save) => commit({ backgroundOpacity }, save)
    }));
  };
  renderOptions();
  const returnFocus = options.returnFocus;
  modal = createModal({
    title: options.t('subtitleOptionsTitle'),
    closeLabel: options.t('dialogClose'),
    content: form,
    size: 'wide',
    scrollable: true,
    mount: mountPlayerUi,
    decorate: options.decorate,
    returnFocus: returnFocus ? () => returnFocus : undefined,
    signal: options.signal,
    actions: [
      { label: options.t('resetToDefault'), kind: 'secondary', run: () => {
        commit({ ...DEFAULT_CAPTION_STYLE });
        renderOptions();
      } },
      { label: options.t('dialogDone'), kind: 'primary', value: true }
    ]
  });
  // A family marker is for discovery/testing only; it never owns shell styles.
  modal.dialog.classList.add('theater-caption-options-dialog');
  await modal.closed;
  if (Object.keys(unsaved).length) options.onChange(unsaved, true);
}

/** A range control reports each step (`save` false) and its release (`save` true); keys do both at once. */
type RangeChange = (value: number, save: boolean) => void;

function captionSizeRow(label: string, value: number, onChange: RangeChange): HTMLElement {
  const row = optionRow(label);
  row.classList.add('theater-caption-size-row');

  const control = document.createElement('div');
  control.className = 'theater-caption-size-control';
  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'theater-caption-slider';
  input.min = '0';
  input.max = String(CAPTION_FONT_SCALES.length - 1);
  input.step = '1';
  input.value = String(CAPTION_FONT_SCALES.indexOf(resolveCaptionFontScale(value) as typeof CAPTION_FONT_SCALES[number]));
  input.setAttribute('aria-label', label);
  const syncValue = () => input.setAttribute('aria-valuetext', `${CAPTION_FONT_SCALES[Number(input.value)] * 100}%`);
  syncValue();
  input.addEventListener('input', () => {
    syncValue();
    onChange(CAPTION_FONT_SCALES[Number(input.value)], false);
  });
  input.addEventListener('change', () => onChange(CAPTION_FONT_SCALES[Number(input.value)], true));

  const marks = document.createElement('div');
  marks.className = 'theater-caption-size-marks';
  CAPTION_FONT_SCALES.forEach((scale) => {
    const mark = document.createElement('span');
    mark.textContent = `${scale * 100}%`;
    marks.appendChild(mark);
  });

  control.append(input, marks);
  row.appendChild(control);
  return row;
}

function fontPresetRow(
  label: string,
  value: CaptionFontPreset,
  onChange: (value: CaptionFontPreset) => void
): HTMLElement {
  const row = optionRow(label);
  row.classList.add('theater-caption-option-stack');
  const choices = document.createElement('div');
  choices.className = 'theater-caption-font-choices';
  const buttons: HTMLButtonElement[] = [];
  CAPTION_FONT_PRESETS.forEach((preset, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theater-caption-font-choice';
    button.textContent = 'Aa';
    button.style.fontFamily = preset.family;
    button.setAttribute('aria-label', `${label} ${index + 1}`);
    button.setAttribute('aria-pressed', String(preset.id === value));
    button.classList.toggle('active', preset.id === value);
    button.addEventListener('click', () => {
      buttons.forEach((candidate) => {
        const active = candidate === button;
        candidate.classList.toggle('active', active);
        candidate.setAttribute('aria-pressed', String(active));
      });
      onChange(preset.id);
    });
    buttons.push(button);
    choices.appendChild(button);
  });
  row.appendChild(choices);
  return row;
}

function paletteRow(options: {
  label: string;
  opacityLabel: string;
  value: string;
  opacity: number;
  colors: readonly string[];
  compact?: boolean;
  onColorChange: (value: string) => void;
  onOpacityChange: RangeChange;
}): HTMLElement {
  const row = optionRow(options.label);
  row.classList.add('theater-caption-option-stack');
  row.classList.toggle('theater-caption-palette-row-compact', options.compact === true);
  const palette = document.createElement('div');
  palette.className = 'theater-caption-palette';
  const swatches: HTMLButtonElement[] = [];
  options.colors.forEach((color, index) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'theater-caption-swatch';
    swatch.style.setProperty('--swatch-color', color);
    swatch.setAttribute('aria-label', `${options.label} ${index + 1}`);
    swatch.setAttribute('aria-pressed', String(color === options.value));
    swatch.classList.toggle('active', color === options.value);
    swatch.addEventListener('click', () => {
      swatches.forEach((candidate) => {
        const active = candidate === swatch;
        candidate.classList.toggle('active', active);
        candidate.setAttribute('aria-pressed', String(active));
      });
      options.onColorChange(color);
    });
    swatches.push(swatch);
    palette.appendChild(swatch);
  });
  row.append(palette, opacityControl(options.opacityLabel, options.opacity, options.onOpacityChange));
  return row;
}

function opacityControl(label: string, value: number, onChange: RangeChange): HTMLElement {
  const control = document.createElement('div');
  control.className = 'theater-caption-opacity-control';
  const header = document.createElement('div');
  header.className = 'theater-caption-opacity-header';
  const text = document.createElement('span');
  text.textContent = label;
  const output = document.createElement('output');
  output.textContent = `${Math.round(value * 100)}%`;
  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'theater-caption-slider';
  input.min = '0';
  input.max = '1';
  input.step = '0.05';
  input.value = String(value);
  input.setAttribute('aria-label', label);
  input.setAttribute('aria-valuetext', output.textContent);
  input.addEventListener('input', () => {
    const next = Number(input.value);
    output.textContent = `${Math.round(next * 100)}%`;
    input.setAttribute('aria-valuetext', output.textContent);
    onChange(next, false);
  });
  input.addEventListener('change', () => onChange(Number(input.value), true));
  header.append(text, output);
  control.append(header, input);
  return control;
}

function shadowRow(
  label: string,
  opacityLabel: string,
  enabled: boolean,
  opacity: number,
  onToggle: (value: boolean) => void,
  onOpacityChange: RangeChange
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'theater-caption-option-row theater-caption-option-stack theater-caption-shadow-row';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  const header = document.createElement('div');
  header.className = 'theater-caption-shadow-header';
  const text = document.createElement('span');
  text.className = 'theater-caption-option-label';
  text.textContent = label;
  const toggle = document.createElement('label');
  toggle.className = 'theater-caption-toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('aria-label', label);
  input.checked = enabled;
  const slider = document.createElement('span');
  slider.className = 'theater-caption-toggle-track';
  input.addEventListener('change', () => onToggle(input.checked));
  toggle.append(input, slider);
  header.append(text, toggle);
  row.append(header, opacityControl(opacityLabel, opacity, onOpacityChange));
  return row;
}

function optionRow(label: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'theater-caption-option-row';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  const text = document.createElement('span');
  text.className = 'theater-caption-option-label';
  text.textContent = label;
  row.appendChild(text);
  return row;
}
