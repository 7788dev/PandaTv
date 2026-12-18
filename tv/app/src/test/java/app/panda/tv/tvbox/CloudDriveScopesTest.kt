package app.panda.tv.tvbox

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CloudDriveScopesTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun `accounts stay in the repository that authorized them and persist across restarts`() {
        val root = temporary.newFolder()
        val a = CloudDriveScopes.store(root, "gateway:repository-a")
        a.save(CloudDriveProvider.QUARK, "__pus=fixture-account")
        assertEquals("__pus=fixture-account", CloudDriveScopes.store(root, "gateway:repository-a").get(CloudDriveProvider.QUARK)?.credential)
        assertNull(CloudDriveScopes.store(root, "gateway:repository-b").get(CloudDriveProvider.QUARK))
        assertNull(a.get(CloudDriveProvider.BAIDU))
        a.remove(CloudDriveProvider.QUARK)
        assertTrue(CloudDriveScopes.store(root, "gateway:repository-a").all().isEmpty())
    }

    @Test fun `anonymous cookies and empty tokens are not a logged in account`() {
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.QUARK, "theme=dark"))
        assertTrue(CloudDriveScopes.validCredential(CloudDriveProvider.QUARK, "__pus=fixture-account"))
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.BAIDU, "BAIDUID=anonymous"))
        assertTrue(CloudDriveScopes.validCredential(CloudDriveProvider.BAIDU, "BDUSS=fixture-account"))
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.PAN115, "UID=fixture"))
        assertTrue(CloudDriveScopes.validCredential(CloudDriveProvider.PAN115, "UID=fixture; CID=fixture; SEID=fixture"))
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.ALIPAN, ""))
    }

    @Test fun `123 credentials retain the account and password required by the config center`() {
        val credential = """{"account":"fixture-user","password":"fixture-password"}"""
        assertTrue(CloudDriveScopes.validCredential(CloudDriveProvider.PAN123, credential))
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.PAN123, "unrelated-token"))
        assertFalse(CloudDriveScopes.validCredential(CloudDriveProvider.PAN123, """{"account":"fixture-user"}"""))
        assertEquals(mapOf("do" to "pan", "action" to "setPan123Account", "account" to "fixture-user", "password" to "fixture-password"),
            PanConfigCloud.parameters(CloudDriveProvider.PAN123, credential))
        assertEquals(mapOf("do" to "pan", "action" to "clearPan123Account"), PanConfigCloud.parameters(CloudDriveProvider.PAN123, null))
    }

    @Test fun `only supported credential interfaces are exposed by a config center`() {
        val supported = PanConfigCloud.providers(setOf("quarkCookie", "ucCookie", "baiduCookie", "pan115Cookie", "pan189Cookie", "pan123Account", "pan139Cookie"))
        assertEquals(setOf(CloudDriveProvider.QUARK, CloudDriveProvider.UC, CloudDriveProvider.BAIDU, CloudDriveProvider.PAN115,
            CloudDriveProvider.TIANYI, CloudDriveProvider.PAN123), supported)
        assertFalse(CloudDriveProvider.ALIPAN in supported)
        assertFalse(CloudDriveProvider.PIKPAK in supported)
        assertFalse(CloudDriveProvider.MOBILE in supported)
        assertNull(PanConfigCloud.parameters(CloudDriveProvider.MOBILE, "unrelated-cookie"))
        assertEquals(mapOf("do" to "pan", "action" to "setQuarkCookie", "value" to "__pus=fixture-account"),
            PanConfigCloud.parameters(CloudDriveProvider.QUARK, "__pus=fixture-account"))
        assertEquals(mapOf("do" to "pan", "action" to "clearBaiduCookie"), PanConfigCloud.parameters(CloudDriveProvider.BAIDU, null))
    }
}
