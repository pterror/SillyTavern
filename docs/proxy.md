# Behind a reverse proxy

The app keeps one WebSocket connection open per browser tab. A proxy in front of it must pass on:

- the `Upgrade` header, or the app can't connect;
- the address the browser used, in `Host` or `X-Forwarded-Host`, or the server takes the page for another site's.

The examples are for a server on the same machine at port 8000. With `whitelistMode` on, the proxy's address must be on the whitelist, and so must the visitor's if the proxy sends it (Apache and Caddy do), unless `enableForwardedWhitelist` is off.

## nginx

```nginx
http {
    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      close;
    }

    server {
        listen 80;
        server_name chat.example;

        location / {
            proxy_pass http://127.0.0.1:8000;
            proxy_http_version 1.1; # the default since 1.29.7
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection $connection_upgrade;
            proxy_set_header Host $http_host;
        }
    }
}
```

`$host` in place of `$http_host` loses the port. A `proxy_set_header` in a `location` replaces all those of the levels above it.

## Apache

2.4.47 or newer, with `mod_proxy` and `mod_proxy_http`:

```apache
<VirtualHost *:80>
    ServerName chat.example
    ProxyPass        "/" "http://127.0.0.1:8000/" upgrade=websocket
    ProxyPassReverse "/" "http://127.0.0.1:8000/"
</VirtualHost>
```

It sends `X-Forwarded-Host` by itself.

## Caddy

```caddy
chat.example {
    reverse_proxy 127.0.0.1:8000
}
```

## Timeouts

The server sends something at least every 15 seconds, so the proxies' default timeouts (60 seconds in nginx and Apache) are long enough.

Sources: [nginx: WebSocket proxying](https://nginx.org/en/docs/http/websocket.html), [Apache: mod_proxy](https://httpd.apache.org/docs/2.4/mod/mod_proxy.html), [Caddy: reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).
