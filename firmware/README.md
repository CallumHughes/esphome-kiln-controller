# ESPHome Kiln API

ESP based controller to control a Kiln and program firing schedules.
The UI lives in this monorepo at [`apps/web`](../apps/web).

## Quickstart

Start with `example_kiln_api.yml`. It targets an M5Stack AtomS3 (ESP32-S3) with a
KMeter-ISO thermocouple amplifier on I2C and an SSR on G38: change the pins and
sensor to match how you connected yours, and autotune the PID gains. The
component needs ESP-IDF (`esp32: framework: type: esp-idf`) and ESPHome ≥ 2026.7.

The most important piece is the climate component with the `kiln` id, that is where
this module interacts with. How you then implement the `sensor` and `heat_output`
doesn't really matter.

If there is some interest I might make some prefabbed PCB's, thumbs up this issue
if interested [#1](https://github.com/kiln-controller/esphome-kiln-api/issues/1)

Upload this using [esphome cli](https://esphome.io/guides/getting_started_command_line/):
```
esphome run example_kiln_api.yml
```

When this upload completes you will find a new Wifi access point, connect to this
and follow the steps on how to connect it to your local Wifi.

If that completes (and your router supports mDNS) you will be able to visit
[http://kiln.local](http://kiln.local)

If that doesn't work check the DHCP leases in your router or something like
[Angry IP scanner](https://angryip.org/download/) to find the device on your network.

Of course you could setup the network with Esphome as well [docs](https://esphome.io/components/wifi/)

## Local test

curl -X POST http://kiln.local/kiln/schedule \
    -H "Content-Type: application/json" \
    -d '{"name":"test","schedule":[[999999,100,1],[10,15,0]]}'

curl -X POST http://kiln.local/number/template_temp/set?value=101

## Credits/Inspiration

* [esphome/esphome](https://www.esphome.io/)
* [jbruce12000/kiln-controller](https://github.com/jbruce12000/kiln-controller/tree/master/public)
* [libretiny-eu/esphome-kickstart](https://github.com/libretiny-eu/esphome-kickstart/tree/master/components/hub_api)
* [ssieb/custom_components](https://github.com/ssieb/custom_components/blob/master/components/web_handler/)