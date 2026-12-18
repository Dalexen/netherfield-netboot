# Starting a computer from the network

1. **Use a cable.** Plug the computer into the same network as the NetBoot
   server. Network booting doesn't work over Wi-Fi, and guest networks usually
   block it.
2. **Open the boot menu.** Turn the computer on and press its boot-menu key
   straight away:

   | Maker | Key |
   | --- | --- |
   | Dell, Lenovo, Acer, Toshiba | F12 |
   | HP | F9 (or Esc, then F9) |
   | ASUS | F8 (laptops: Esc) |
   | MSI, ASRock | F11 |
   | Gigabyte | F12 |

3. **Choose the network entry** — it says *Network*, *PXE*, *LAN*, *NIC* or
   *IPv4*. (Choose IPv4, not IPv6.)
4. **Pick a system** from the NetBoot menu.

## No network entry?

Open the firmware settings (usually **F2** or **Del** at start-up) and look for
*Network stack*, *PXE*, *Boot from LAN* or *Onboard NIC boot ROM*. Turn it on,
save, and try again.

## Virtual machines

Set the VM's boot order to *Network* first, and attach its network adapter in
**bridged** mode (NAT networks don't see your home network's DHCP).

## Problems

| What you see | What it means |
| --- | --- |
| `PXE-E53: No boot filename received` / "No offer received" | The computer didn't hear NetBoot. Same network? Is the Activity page showing the request? |
| A *Secure Boot violation* message | Turn Secure Boot off for the installation. |
| Linux stops at `(initramfs)` | Usually not enough memory for a live system that loads into RAM. |
| `Connection timed out` in iPXE | The computer can't reach `http://<server>:8086`. Check `SERVER_IP` in Settings › Network. |
| The menu shows but no images | Images appear once they are **Ready** and "In the boot menu". |
