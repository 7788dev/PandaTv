import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.util.Base64;

// Run in source-file mode inside the release job. The keystore never touches disk.
class SignUpdate {
    public static void main(String[] args) throws Exception {
        byte[] data = Base64.getMimeDecoder().decode(System.getenv("TV_KEYSTORE_BASE64"));
        KeyStore store = KeyStore.getInstance("JKS");
        store.load(new ByteArrayInputStream(data), System.getenv("TV_STORE_PASSWORD").toCharArray());
        PrivateKey key = (PrivateKey) store.getKey(
            System.getenv("TV_KEY_ALIAS"), System.getenv("TV_KEY_PASSWORD").toCharArray());
        Signature signer = Signature.getInstance("SHA256withRSA");
        signer.initSign(key);
        signer.update("Panda Release v1\n".getBytes(StandardCharsets.UTF_8));
        signer.update(System.in.readAllBytes());
        System.out.print(Base64.getEncoder().encodeToString(signer.sign()));
    }
}
