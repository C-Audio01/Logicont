// Only these fields have physical defaults mixed with legacy choice indices.
function physical(type: string, key: string) {
  return (['HiPassFilter','LoPassFilter'].includes(type) && key === 'slope')
    || (type === 'BandPassFilter' && ['highPassSlope','lowPassSlope'].includes(key))
    || (type === 'Exciter' && key === 'highPassSlope')
    || (type === 'IRReverb' && key === 'latency');
}
export function optionIndex(type: string, key: string, options: readonly string[], value: number) {
  if (type === 'Phaser' && key === 'stages' && value >= 6) return options.indexOf(String(value));
  const i = physical(type,key) ? options.indexOf(String(value)) : -1;
  return i >= 0 ? i : Math.round(value);
}
export function optionValue(type: string, key: string, label: string, index: number) {
  return physical(type,key) ? Number(label) : index;
}
export function migrateParams(type: string, input: Record<string,number>) {
  if (!['FiveBandPEQ','FifteenBandPEQ'].includes(type)) return input;
  const result = {...input};
  for (const [key,value] of Object.entries(input)) {
    const m = /^(frequencies|gains|qValues|filterTypes|enabledBands)_(\d+)$/.exec(key);
    if (!m) continue;
    const target = m[1]+'['+m[2]+']';
    if (!(target in input)) result[target] = value;
    delete result[key];
  }
  return result;
}
