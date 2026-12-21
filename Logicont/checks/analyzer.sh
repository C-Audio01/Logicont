#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
lib="$(dirname "$(readlink -f "$(command -v gradle)")")/../lib"
f=app/src/main/java/com/acousticdsp/app/service/AudioCaptureDspService.kt
name=AnalyzerTest
mkdir -p app/build/checks
{
echo 'import com.acousticdsp.app.audio.NativeDspProcessor
class Harness {
    private var dspProcessor: NativeDspProcessor? = null
    private var captureLoopActive = true
    private var latestAnalyzerJson = ""'
sed -n '/private val analyzerWorkerBusy/,$p' "$f" | sed '/Process.setThreadPriority/d;$d'
cat checks/AnalyzerCheck.kt
echo '}
fun main() { Harness().verify() }'
} > app/build/checks/$name.kt
cp="app/build/tmp/kotlin-classes/debug:$lib/kotlin-stdlib-1.9.23.jar"
java -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -Xskip-metadata-version-check -classpath "$cp" -d app/build/checks/$name.jar app/build/checks/$name.kt
java -cp "$cp:app/build/checks/$name.jar" "${name}Kt" > app/build/checks/$name.txt
python - "$name" <<'PY'
import sys,json
for line in open('app/build/checks/'+sys.argv[1]+'.txt'):
 n,s=line.split(' ',1); data=json.loads(s)
 assert len(data['l'])==len(data['r'])==min(int(n),1024)
 assert len(data['pre'])==len(data['post'])==128
 print('PASS',n)
PY
