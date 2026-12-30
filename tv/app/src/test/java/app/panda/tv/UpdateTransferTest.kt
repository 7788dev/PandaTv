package app.panda.tv

import app.panda.tv.data.TvUpdates
import app.panda.tv.data.TvRelease
import app.panda.tv.model.Json
import app.panda.tv.net.UpdateStream
import app.panda.tv.net.UpdateTransfer
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.util.Base64

class UpdateTransferTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun newerManifestCanArriveAfterAFastCachedResponse() {
        val found = TvUpdates.latestManifest { url ->
            if (url.startsWith("https://github.com/")) {
                Thread.sleep(340)
                TvRelease("1.10.0", url)
            } else TvRelease("1.9.9", url)
        }
        assertEquals("1.10.0", found?.version)
    }

    @Test fun fallsBackToAFullGetWhenAllRangesFail() {
        val data = ByteArray(1024) { it.toByte() }
        val sha = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val destination = File(temp.root, "Panda.apk")
        val sources = listOf("https://a.example.org/", "https://b.example.org/")
        val part = UpdateTransfer.partial(temp.root, sha)
        part.writeBytes(data.copyOf(8))
        val requests = mutableListOf<String?>()
        UpdateTransfer.download("package", data.size.toLong(), sha, destination, sources, -1,
            open = { url, range, _ ->
                requests.add(range)
                if (range != null) throw IOException("416")
                UpdateStream(200, url, data.size.toLong(), data.inputStream(), {})
            }, checkActive = {}, progress = {})
        assertEquals(listOf("bytes=8-", "bytes=8-", null), requests)
        assertArrayEquals(data, destination.readBytes())
    }

    @Test fun slowStreamIsKeptUntilTheNewRangeActuallyProducesData() {
        val data = ByteArray(512 * 1024) { (it % 251).toByte() }
        val sha = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val sources = listOf("https://a.example.org/", "https://b.example.org/")
        for (canResume in listOf(false, true)) {
            val destination = File(temp.root, "Panda-$canResume.apk")
            val requests = mutableListOf<String?>()
            var originalClosed = false
            val phases = mutableListOf<String>()
            var time = 10000L
            UpdateTransfer.download("package", data.size.toLong(), sha, destination, sources, -1,
                open = { url, range, probe ->
                    if (probe) {
                        UpdateStream(206, url, 131072, data.inputStream(0, 131072), {}, "bytes 0-131071/${data.size}")
                    } else {
                        requests.add(range)
                        if (range == null) {
                            UpdateStream(200, url, data.size.toLong(), data.inputStream(), { originalClosed = true })
                        } else {
                            assertFalse(originalClosed)
                            val body = if (canResume) data.inputStream(65536, data.size - 65536) else byteArrayOf().inputStream()
                            UpdateStream(206, url, data.size - 65536L, body, {}, "bytes 65536-${data.lastIndex}/${data.size}")
                        }
                    }
                }, checkActive = {}, progress = { phases.add(it.phase) }, clock = { time += 5500L; time })
            assertTrue(originalClosed)
            assertEquals(listOf(null, "bytes=65536-"), requests)
            assertEquals(canResume, "switching" in phases)
            assertArrayEquals(data, destination.readBytes())
        }
    }

    @Test fun signedReleasesUseTheExactPayloadAndTrustedKey() {
        val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val key = Base64.getEncoder().encodeToString(pair.public.encoded)
        val payload = Json.stringify(mapOf("tag_name" to "v2.0.0", "body" to "播放优化",
            "html_url" to "https://github.com/7788dev/PandaTv/releases/tag/v2.0.0"))
        val signature = Signature.getInstance("SHA256withRSA").run {
            initSign(pair.private)
            update("Panda Release v1\n$payload".toByteArray())
            Base64.getEncoder().encodeToString(sign())
        }
        val envelope = Json.stringify(mapOf("payload" to payload, "signature" to signature))
        assertEquals("[$payload]", TvUpdates.signedRelease(envelope, key))
        assertTrue(runCatching { TvUpdates.signedRelease(envelope.replace("播放优化", "其他"), key) }.isFailure)
        assertTrue(runCatching { TvUpdates.signedRelease(envelope) }.isFailure)
    }

    @Test fun resumesAfterCancellationAndRejectsAnIncorrectContentRange() {
        val data = ByteArray(160000) { (it % 251).toByte() }
        val sha = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        val destination = File(temp.root, "Panda.apk")
        val sources = listOf("https://a.example.org/", "https://b.example.org/")
        var cancelled = false
        val first = runCatching {
            UpdateTransfer.download("package", data.size.toLong(), sha, destination, sources, -1,
                open = { url, _, _ -> UpdateStream(200, url, data.size.toLong(), data.inputStream(), {}) },
                checkActive = { if (cancelled) throw InterruptedException() }, progress = { cancelled = true })
        }
        assertTrue(first.exceptionOrNull() is InterruptedException)
        assertFalse(destination.exists())
        val saved = UpdateTransfer.partial(temp.root, sha).length()
        assertTrue(saved in 1L until data.size.toLong())
        val requests = mutableListOf<String?>()
        UpdateTransfer.download("package", data.size.toLong(), sha, destination, sources, -1,
            open = { url, range, _ ->
                requests.add(range)
                val offset = if (requests.size == 1) 0 else saved.toInt()
                UpdateStream(206, url, (data.size - offset).toLong(), data.inputStream(offset, data.size - offset), {},
                    "bytes $offset-${data.lastIndex}/${data.size}")
            }, checkActive = {}, progress = {})
        assertEquals(listOf("bytes=$saved-", "bytes=$saved-"), requests)
        assertArrayEquals(data, destination.readBytes())
    }
}
