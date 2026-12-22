package com.acousticdsp.app.service

import java.io.DataInputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Pipe reads may split a stereo frame at any byte. Never pad a truncated block. */
internal class PcmPipe(source: InputStream, frames: Int, floating: Boolean) {
    private val input = DataInputStream(source)
    private val bytes = ByteArray(frames * if (floating) 8 else 4)
    private val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.nativeOrder())
    private val floats = if (floating) buffer.asFloatBuffer() else null
    private val shorts = if (!floating) buffer.asShortBuffer() else null

    fun read(f: FloatArray?, s: ShortArray?): Int {
        input.readFully(bytes)
        if (floats != null) {
            floats.rewind()
            floats.get(f!!)
            return f.size
        }
        shorts!!.rewind()
        shorts.get(s!!)
        return s.size
    }
}
