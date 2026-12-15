// Exercise the patched StaticHandler against the candidate JAR on loopback.
import com.sun.net.httpserver.HttpServer;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import peergos.server.net.CspHost;
import peergos.server.net.StaticHandler;

class VerifyCycle130Headers {
    static class Handler extends StaticHandler {
        Handler() {
            super(new CspHost(Optional.of("http://"), "example.test", Optional.empty()),
                  List.of(), List.of(), List.of(), true, false, Optional.empty());
        }
        public Asset getAsset(String path) throws IOException {
            if (path.startsWith("guuu-cast/") || path.startsWith("apps/sandbox/guuu-cast/")) {
                try (InputStream input = getClass().getClassLoader().getResourceAsStream("webroot/" + path)) {
                    if (input == null) throw new FileNotFoundException(path);
                    return new Asset(input.readAllBytes());
                }
            }
            return new Asset("synthetic".getBytes(StandardCharsets.UTF_8));
        }
    }

    static String request(int port, String host, String path, int status) throws Exception {
        try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), port)) {
            socket.setSoTimeout(5000);
            String req = "GET " + path + " HTTP/1.1\r\nHost: " + host
                + "\r\nUser-Agent: test\r\nConnection: close\r\n\r\n";
            socket.getOutputStream().write(req.getBytes(StandardCharsets.US_ASCII));
            String response = new String(socket.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
            if (!response.startsWith("HTTP/1.1 " + status)) throw new AssertionError(response);
            return response.split("\\r\\n\\r\\n", 2)[0].toLowerCase(java.util.Locale.ROOT);
        }
    }

    public static void main(String[] args) throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", new Handler());
        server.start();
        try {
            int port = server.getAddress().getPort();
            for (String path : List.of("/guuu-cast/", "/guuu-cast/index.html")) {
                String headers = request(port, "example.test", path, 200);
                if (!headers.contains("content-type: text/html")
                    || !headers.contains("connection-allowlist: (response-origin); webrtc=allow")
                    || !headers.contains("default-src 'none'")
                    || !headers.contains("frame-ancestors 'none'")
                    || !headers.contains("permissions-policy: camera=(), microphone=()"))
                    throw new AssertionError("Missing receiver policy: " + path);
            }
            for (String[] target : List.of(
                    new String[]{"/guuu-cast/js/cast-session.js", "text/javascript"},
                    new String[]{"/guuu-cast/js/cast-receiver.js", "text/javascript"},
                    new String[]{"/guuu-cast/css/app.css", "text/css"},
                    new String[]{"/index.html", "text/html"})) {
                String headers = request(port, "example.test", target[0], 200);
                if (!headers.contains("content-type: " + target[1]) || headers.contains("webrtc=allow"))
                    throw new AssertionError("Unexpected policy: " + target[0]);
            }
            request(port, "guuu.example.test", "/guuu-cast/", 404);
            request(port, "example.test", "/guuu-cast/private.json", 404);
            System.out.println("Cycle 130 synthetic StaticHandler headers: 8 cases passed");
        } finally {
            server.stop(0);
        }
    }
}
