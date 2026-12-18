package app.panda.tv.net

import app.panda.tv.tvbox.TvBoxSpiderRuntime
import com.github.catvod.crawler.Spider
import okhttp3.Dns
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ProxySelector
import java.net.UnknownHostException

class PublicNetworkTest {
    private val ipv6Fake = InetAddress.getByName("2001:2::1")
    private val ipv4Fake = InetAddress.getByName("198.18.0.1")

    @Test
    fun `checked addresses prefer IPv4 Fake IP when Android returns IPv6 first`() {
        assertEquals(
            listOf(ipv4Fake, ipv6Fake),
            PublicNetwork.checkedAddresses("media.example.org", listOf(ipv6Fake, ipv4Fake)),
        )
    }

    @Test
    fun `IPv6 Fake IP literals stay blocked while resolved Fake IPs are allowed`() {
        assertFalse(PublicNetwork.isPublicAddress("2001:2::1", allowFakeIp = false))
        assertTrue(PublicNetwork.isPublicAddress("2001:2::1", allowFakeIp = true))
        assertFalse(PublicNetwork.isPublicAddress("2001:2:0:1::1", allowFakeIp = false))
        assertTrue(PublicNetwork.isPublicAddress("2001:2:0:1::1", allowFakeIp = true))
        assertTrue(PublicNetwork.isPublicAddress("2001:3::1", allowFakeIp = false))
        assertThrows(PublicNetworkException::class.java) {
            PublicNetwork.validatePublicUrl("http://[2001:2::1]/api")
        }
    }

    @Test
    fun `public dual stack answers keep resolver order`() {
        val ipv6Public = InetAddress.getByName("2400:3200::1")
        val ipv4Public = InetAddress.getByName("223.5.5.5")
        assertEquals(
            listOf(ipv6Public, ipv4Public),
            PublicNetwork.checkedAddresses("media.example.org", listOf(ipv6Public, ipv4Public)),
        )
    }

    @Test
    fun `mixed private answers stay rejected even with a Fake IP answer`() {
        listOf("127.0.0.1", "192.168.1.20", "fdfe:dcba:9876::1", "fe80::1").forEach { raw ->
            assertThrows(UnknownHostException::class.java) {
                PublicNetwork.checkedAddresses(
                    "media.example.org",
                    listOf(ipv4Fake, InetAddress.getByName(raw)),
                )
            }
        }
    }

    @Test
    fun `production JAR client sorts an unsorted resolver result with IPv4 first`() {
        val unsorted = OkHttpClient.Builder().dns(object : Dns {
            override fun lookup(hostname: String) = listOf(ipv6Fake, ipv4Fake)
        }).build()
        val client = TvBoxSpiderRuntime.jarHttpClient(unsorted)
        assertEquals(
            listOf(ipv4Fake, ipv6Fake),
            client.dns.lookup("plugin.example.org"),
        )
        assertNull(client.proxy)
        assertSame(ProxySelector.getDefault(), client.proxySelector)
    }

    @Test
    fun `safe DNS sorts answers and rejects mixed private answers`() {
        val dns = PublicNetwork.safeDns(object : Dns {
            override fun lookup(hostname: String) = listOf(ipv6Fake, ipv4Fake)
        })
        assertEquals(listOf(ipv4Fake, ipv6Fake), dns.lookup("media.example.org"))

        val mixed = PublicNetwork.safeDns(object : Dns {
            override fun lookup(hostname: String) = listOf(ipv4Fake, InetAddress.getByName("127.0.0.1"))
        })
        assertThrows(UnknownHostException::class.java) { mixed.lookup("media.example.org") }
    }

    @Test
    fun `public HTTP client preserves the system proxy selector`() {
        val client = PublicNetwork.publicHttpClientBuilder().build()
        assertNull(client.proxy)
        assertSame(ProxySelector.getDefault(), client.proxySelector)
    }

    @Test
    fun `Spider client rebuilds after safe DNS changes`() {
        val first = object : Dns {
            override fun lookup(hostname: String) = listOf(ipv4Fake)
        }
        val second = object : Dns {
            override fun lookup(hostname: String) = listOf(ipv6Fake, ipv4Fake)
        }
        try {
            Spider.setSafeDns(first)
            assertEquals(first, Spider.client().dns)
            Spider.setSafeDns(second)
            assertEquals(second, Spider.client().dns)
        } finally {
            Spider.setSafeDns(Dns.SYSTEM)
        }
    }
}
