# تغییرات (نسخه‌ی اصلاح‌شده‌ی Direct-Lover 3.1.0)

## Worker (src/)
• `dnsTunnel.js` (جدید): DNS داخل خود Worker با DoH جواب داده می‌شه. VLESS UDP/53 و TCP/53 به resolverهای Cloudflare (که Worker نمی‌تونه مستقیم بهشون وصل بشه) از این مسیر می‌رن. سایر UDP (QUIC و ...) و VLESS MUX سریع refuse می‌شن تا کلاینت به TCP برگرده.
• `tunnel.js`: `cmd` هدر VLESS/Trojan حالا واقعاً استفاده می‌شه (قبلاً نادیده گرفته می‌شد و UDP مثل TCP دایال می‌شد).
• xhttp فقط VLESS: Trojan روی xhttp رد می‌شه. Response بلافاصله برمی‌گرده (هدر VLESS تو پس‌زمینه پارس می‌شه) با `application/octet-stream`، `IdentityTransformStream`، و half-close سمت مقصد بعد از تموم شدن آپلود کلاینت.
• `worker.js`: مسیر xhttp دیگه با `routeBase` (مسیر API پنل) match نمی‌شه.
• `relays.js`: sniff هدر Host برای HTTP (پورت 80) کنار SNI.

## کانفیگ کلاینت (generators.js)
• Xray JSON: قالب کامل با `dns`، `dns-out`، outboundهای `direct`/`block` (قبلاً تعریف نشده بودن)، sniffing با `routeOnly`، routing با `IPIfNonMatch`، balancer `leastPing`.
• xhttp فقط تو لینک URI هست (فقط VLESS)؛ خروجی Xray JSON همیشه WS هست. `mux` برای VLESS خاموشه.
• Sing-box: outboundهای `select`/`auto`/`direct` ساخته می‌شن، rule مربوط به `sniff` و reject UDP/QUIC اضافه شد، DNS محلی قابل تنظیمه (نه 223.5.5.5).
• Clash/Mihomo: بخش `dns` (fake-ip) و `sniffer` و قوانین bypass/UDP.

## گزینه‌های جدید (داشبورد › Tunnel DNS & Client Config)
`udpDns`, `xhttpContentType`, `clientRemoteDns`, `clientLocalDns`, `clientSniffing`, `clientUdpPolicy`, `clientBypass`, `clientBlockAds`, `clientBalancer`.

## تست
`npm test` (تست‌های یکپارچه با سوکت و DoH ساختگی).

## اضافه‌شده در این آپدیت
• ‏ساب (URI) حالا هر دو WS و xhttp رو می‌تونه مستقل بده: `subWs` و `subXhttp` تو داشبورد (بخش «Subscription Transports»). اگه هر دو روشن باشن، هر پروکسی VLESS دو تا لینک می‌ده (`-tag` برای WS و `-tag-XH` برای xhttp). Trojan همیشه WS هست چون xhttp فقط VLESS پشتیبانی می‌شه.
• ‏`alpn` درست شد: WS با `http/1.1`، xhttp با `h2`.
• ‏xhttp بدون دامین سفارشی (`xhttpDomain` تو داشبورد) کلاً از ساب حذف می‌شه، چون gRPC/h2 رو گواهی مشترک `*.workers.dev` درست جواب نمی‌ده؛ وقتی دامین ست بشه، SNI و Host خودِ xhttp از همون دامین میان (نه دامین WS).
• ‏Xray JSON (v.json) همیشه WS می‌سازه؛ xhttp فقط تو خروجی URI هست، چون قبلاً گفتی JSON لازم نداری.
• ‏رمزنگاری XOR جدول رشته‌های Worker (`stealth-template-encoded.js`) از XOR تک‌بایتی با دوره‌ی ۱۱ (قابل حدس با فرکانس‌شماری) به یک keystream به‌ازای هر رشته و هر موقعیت بایت عوض شد (هم seed، هم اندیس رشته، هم موقعیت بایت تو هش قاطی می‌شن)، پس دیگه الگوی تکراری نداره و دو بایت یکسان تو کل جدول هیچ‌وقت کلید یکسان نمی‌گیرن. سازوکار «هر دیپلوی یه کلید جدید» (`forgeStealthBundle`/`deriveXorKey`) هم با همین الگوریتم آپدیت شد؛ تست‌های خود پروژه (`src/utils/directLoverPatch.test.ts`, ۱۶/۱۶) پاس می‌شن.

## آپدیت: شبکه‌ی ورکر + دیپلویر (مقایسه با TCB)
• ‏`tunnel.js`: اگه اتصال مستقیم باز شه ولی مقصد بدون هیچ بایتی ببنده (یا `TCP_FIRST_READ_TIMEOUT_MS` ساکت بمونه)، payload اول فقط یک‌بار از مسیر relay (ProxyIP/NAT64) دوباره فرستاده می‌شه. مقصدی که جواب بده هیچ‌وقت replay نمی‌شه.
• ‏`tunnel.js`: کش ۶۰ثانیه‌ای DoH برای حالت single-stack (یک fetch کمتر برای هر اتصال جدید).
• ‏`config.js`: سقف صف آپلود ۴MB/256 → ۱۲MB/1024 تا آپلود تند کل اتصال رو نبنده.
• ‏تست‌های ۶ و ۷ (replay و کنترلش) اضافه شد: `npm test`.
• دیپلویر: انتخاب relay (prowlvp / api.cloudflare.com / شخصی)، دکمه‌ی ساخت توکن با مجوزهای از پیش‌پرشده و اسم رندوم، تشخیص خودکار Account ID، و چرخش رندوم کلید XOR بعد از هر دیپلوی موفق.
• ‏اسنیپت relay حالا `/accounts` و `/user/tokens/verify` رو هم رد می‌کنه (لازم برای تشخیص خودکار Account ID).
