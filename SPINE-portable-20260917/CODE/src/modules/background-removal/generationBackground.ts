export const GENERATION_BACKGROUNDS = ['auto', 'transparent', 'white', 'green', 'blue', 'red'] as const;
export type GenerationBackground = typeof GENERATION_BACKGROUNDS[number];

export const generationBackgroundOptions = [
  { value: 'transparent', label: '透明', color: null },
  { value: 'white', label: '白色', color: { r: 255, g: 255, b: 255 } },
  { value: 'green', label: '绿色', color: { r: 0, g: 255, b: 0 } },
  { value: 'blue', label: '蓝色', color: { r: 0, g: 0, b: 255 } },
  { value: 'red', label: '红色', color: { r: 255, g: 0, b: 0 } },
] as const;

export function generationBackgroundColor(value: GenerationBackground = 'transparent') {
  if (value === 'transparent' || value === 'auto') return null;
  return generationBackgroundOptions.find((entry) => entry.value === value)!.color;
}

export function generationBackgroundPrompt(value: GenerationBackground = 'transparent'): string {
  if (value === 'auto') return '';
  if (value === 'transparent') return '背景技术要求：输出带有效透明 alpha 的 PNG，无背景、底色、场景或棋盘格；此要求仅作用于背景，不改变用户提示词定义的角色、服装或配色。模型返回后仍须检查实际透明度。';
  const option = generationBackgroundOptions.find((entry) => entry.value === value)!;
  if (!option.color) return '';
  const { r, g, b } = option.color;
  return `背景技术要求：使用均匀纯${option.label}背景（RGB ${r}, ${g}, ${b}），无渐变、纹理、场景或投影，便于后续去背景；此要求仅作用于背景，不改变用户提示词定义的角色、服装或配色。`;
}
