package app.panda.tv.tvbox

import app.panda.tv.net.PublicNetwork
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.InetAddress
import java.net.UnknownHostException

class TvBoxSnifferTest {
    @Test
    fun usesTheResourcePathOrMimeRatherThanTheNestedParserQuery() {
        assertEquals("hls", TvBoxSniffer.mediaFormat("https://media.example.org/stream", "application/vnd.apple.mpegurl; charset=utf-8"))
        assertEquals("mp4", TvBoxSniffer.mediaFormat("https://media.example.org/signed/123", "video/mp4"))
        assertNull(TvBoxSniffer.mediaFormat("https://parser.example.org/?url=https://media.example.org/video.mp4"))
        assertEquals("https://media.example.org/video.mp4", TvBoxSniffer.normalize("Ksvideo-https://media.example.org/video.mp4"))
    }

    @Test
    fun browserTransportUsesOnlyValidatedDnsAnswers() {
        val public = InetAddress.getByAddress(byteArrayOf(8, 8, 8, 8))
        val private = InetAddress.getByAddress(byteArrayOf(10, 0, 0, 2))
        assertEquals(listOf(public), PublicNetwork.checkedAddresses("parser.example.org", listOf(public)))
        assertThrows(UnknownHostException::class.java) {
            PublicNetwork.checkedAddresses("parser.example.org", listOf(public, private))
        }
    }
}
