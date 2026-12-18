package app.panda.tv.tvbox

import okhttp3.Dns
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.InetAddress
import java.net.UnknownHostException

class TvBoxDnsTest {
    private fun client(vararg addresses: String) = TvBoxSpiderRuntime.jarHttpClient(OkHttpClient.Builder().dns(object : Dns {
        override fun lookup(hostname: String) = addresses.map(InetAddress::getByName)
    }).build())

    @Test fun `the production JAR client accepts hostname answers from a Fake IP router`() {
        val addresses = listOf("198.18.0.1", "198.19.255.254")
        assertEquals(addresses, client(*addresses.toTypedArray()).dns.lookup("plugin.example.org").map { it.hostAddress })
    }

    @Test fun `the production JAR client does not admit a literal Fake IP target`() {
        assertThrows(UnknownHostException::class.java) { client("198.18.0.1").dns.lookup("198.18.0.1") }
    }

    @Test fun `mixed private answers remain rejected by the production JAR client`() {
        assertThrows(UnknownHostException::class.java) { client("198.18.0.1", "127.0.0.1").dns.lookup("plugin.example.org") }
        assertThrows(UnknownHostException::class.java) { client("192.168.1.20").dns.lookup("plugin.example.org") }
    }
}
