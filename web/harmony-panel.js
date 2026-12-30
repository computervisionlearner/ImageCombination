import { $ } from './editor.js';
import { preset } from './harmony.js';

export function harmonyPanel() {
  const mode = $('harmonyMode');
  const strengths = ['sharpness', 'contrast'];
  const switches = ['noise', 'ringing', 'seams'];
  for (const key of strengths) {
    $(key).oninput = () => ($(key + 'Value').value = $(key).value + '%');
  }
  function apply(state) {
    mode.value = state.mode;
    for (const key of strengths) {
      $(key).value = state[key];
      $(key).oninput();
    }
    for (const key of switches) $(key).checked = state[key];
    $('tuning').hidden = state.mode === 'classic';
    $('modeNote').textContent = {
      smart: '保留常规增强，适度抑制异常锐化和颗粒。',
      detail: '优先保留细线与纹理，默认不降噪。',
      natural: '加强异常纹理和局部反差的协调。',
      classic: '沿用 v0.7 的亮度细节融合与双向羽化。',
    }[state.mode];
  }
  mode.onchange = () => apply(preset(mode.value));
  $('resetHarmony').onclick = mode.onchange;
  apply(preset('smart'));
  return {
    apply,
    read() {
      const state = preset(mode.value);
      for (const key of strengths) state[key] = +$(key).value;
      for (const key of switches) state[key] = $(key).checked;
      return state;
    },
  };
}
