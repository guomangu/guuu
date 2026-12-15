// Local synthetic check of the patched Peergos StaticHandler response headers.
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import peergos.server.net.CspHost;
import peergos.server.net.StaticHandler;

class VerifyCycle129Headers {
    static class Handler extends StaticHandler {
        Handler() {
            super(new CspHost(Optional.of("http://"), "example.test", Optional.empty()),
                  List.of(), List.of(), List.of(), true, false, Optional.empty());
        }
        public Asset getAsset(String path) {
            return new Asset("/* synthetic */".getBytes(StandardCharsets.UTF_8));
        }
    }

    static String request(int port, String host, String path) throws Exception {
        try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), port)) {
            socket.setSoTimeout(5000);
            String req = "GET " + path + " HTTP/1.1\r\nHost: " + host
                + "\r\nUser-Agent: test\r\nConnection: close\r\n\r\n";
            socket.getOutputStream().write(req.getBytes(StandardCharsets.US_ASCII));
            String response = new String(socket.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
            if (!response.startsWith("HTTP/1.1 200")) throw new AssertionError(response);
            return response.split("\\r\\n\\r\\n", 2)[0].toLowerCase(java.util.Locale.ROOT);
        }
    }

    public static void main(String[] args) throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", new Handler());
        server.start();
        try {
            int port = server.getAddress().getPort();
            String dedicated = request(port, "guuu.example.test", "/guuu-sw-sandbox.js");
            if (!dedicated.contains("connect-src") || !dedicated.contains("https://api.themoviedb.org")
                || !dedicated.contains("connection-allowlist: (\"https://api.themoviedb.org/*\" response-origin)"))
                throw new AssertionError("Dedicated worker lacks its restricted policy");
            for (String[] target : List.of(
                    new String[]{"guuu.example.test", "/sw-sandbox.js"},
                    new String[]{"guuu.example.test", "/sandbox.js"},
                    new String[]{"guuu.example.test", "/index.html"},
                    new String[]{"example.test", "/guuu-sw-sandbox.js"})) {
                String headers = request(port, target[0], target[1]);
                if (headers.contains("api.themoviedb.org") || headers.contains("connection-allowlist:"))
                    throw new AssertionError("Policy leaked to " + target[0] + target[1]);
            }
            System.out.println("Cycle 129 synthetic StaticHandler headers: 5 cases passed");
        } finally {
            server.stop(0);
        }
    }
}
