import json,pathlib
s=(pathlib.Path(__file__).resolve().parents[1]/'web/src/data/fxCatalog.ts').read_text()
for m in json.JSONDecoder().raw_decode(s.split('export const FX_CATALOG: FxDefinition[] = ')[1])[0]:
 p={v['key']:v['defaultValue'] for v in m['params']}
 def emit(label):
  print(m['type'],label,*[f'{k}={v}' for k,v in p.items()],sep='\t')
 emit('default')
 for v in m['params']:
  for bound in ['min','max']:
   if v[bound]!=v['defaultValue']:
    p[v['key']]=v[bound]
    emit(v['key']+'.'+bound)
    p[v['key']]=v['defaultValue']
