import ExpoModulesCore
import CoreBluetooth
import Foundation

// The app's link to the ESO Save board. The board's side, and the frames it sends, are in
// board/src/main.cpp; the same putting-together, in JavaScript, is board/tools/link.mjs.
public class EsosaveBleModule: Module {
  private var puller: BoardPuller?

  public func definition() -> ModuleDefinition {
    Name("EsosaveBle")

    // how far a whole report has come: { got, size } in bytes
    Events("progress")

    // pull(seconds, whole): finds the nearest board, asks for its newest transmission, and answers
    // { name, info, id, size, whole, file (base64) }; or fails with a sentence the crew can read.
    // `whole`: the whole report (for its ECG) where the board holds it, and the board is told to keep
    // whole reports from now on; without it, the vitals only, and the board is told to keep only those.
    // `seconds` is how long finding the board and getting it started may take; a whole report then
    // goes on for as long as pieces keep coming.
    AsyncFunction("pull") { (seconds: Double, whole: Bool, promise: Promise) in
      DispatchQueue.main.async {
        self.puller?.fail("Stopped.")
        let p = BoardPuller(seconds: seconds, whole: whole, progress: { [weak self] got, size in
          self?.sendEvent("progress", ["got": got, "size": size])
        }) { [weak self] result, why in
          self?.puller = nil
          if let result = result { promise.resolve(result) } else { promise.reject("ESOSAVE_BOARD", why ?? "The gateway could not be reached.") }
        }
        self.puller = p
        p.start()
      }
    }

    AsyncFunction("stop") { () -> Bool in
      DispatchQueue.main.async { self.puller?.fail("Stopped.") }
      return true
    }
  }
}

final class BoardPuller: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  static let svc = CBUUID(string: "7E5A0001-0947-411F-9225-84A1AF6B1F7C")
  static let info = CBUUID(string: "7E5A0002-0947-411F-9225-84A1AF6B1F7C")
  static let ctrl = CBUUID(string: "7E5A0003-0947-411F-9225-84A1AF6B1F7C")
  static let data = CBUUID(string: "7E5A0004-0947-411F-9225-84A1AF6B1F7C")

  private let seconds: Double
  private let whole: Bool
  private let progress: (Int, Int) -> Void
  private var done: (([String: Any]?, String?) -> Void)?
  private var central: CBCentralManager?
  private var board: CBPeripheral?
  private var bestRssi: Int = -1000
  private var ctrlCh: CBCharacteristic?
  private var dataCh: CBCharacteristic?
  private var infoText: String = ""
  private var infoRead: Bool = false
  private var notifyOn: Bool = false
  private var asked: Bool = false
  private var wholeMode: Bool = false       // the whole report is coming: a piece that went missing is asked for again
  private var lastPiece = Date()
  private var lastAsk = Date.distantPast
  private var lastSaid = Date.distantPast
  private var watch: Timer?
  private var timer: Timer?
  private var pickTimer: Timer?
  private var found: Bool = false
  // the transmission, as it comes
  private var started: Bool = false
  private var headId: UInt32 = 0
  private var headSize: UInt32 = 0
  private var headCrc: UInt32 = 0
  private var file = Data()
  private var next: Int = 0

  init(seconds: Double, whole: Bool, progress: @escaping (Int, Int) -> Void, done: @escaping ([String: Any]?, String?) -> Void) {
    self.seconds = seconds
    self.whole = whole
    self.progress = progress
    self.done = done
    super.init()
  }

  func start() {
    central = CBCentralManager(delegate: self, queue: DispatchQueue.main)
    timer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
      guard let me = self else { return }
      me.fail(me.found ? "The gateway was found but did not hand anything over. Try again." : "Can't find the gateway. It turns itself off to save its battery: press its button to turn it on, hold it within a few feet of the iPad, and try again. If its screen stays dark, charge it.")
    }
  }

  func fail(_ why: String) { finish(nil, why) }

  private func finish(_ result: [String: Any]?, _ why: String?) {
    guard let d = done else { return }
    done = nil
    timer?.invalidate()
    watch?.invalidate()
    pickTimer?.invalidate()
    if let c = central {
      if c.state == .poweredOn { c.stopScan() }
      if let b = board { c.cancelPeripheralConnection(b) }
    }
    d(result, why)
  }

  // ---- finding it
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    switch central.state {
    case .poweredOn:
      central.scanForPeripherals(withServices: [BoardPuller.svc], options: nil)
    case .poweredOff:
      fail("Bluetooth is off on this iPad. Turn it on and try again.")
    case .unauthorized:
      fail("ESO Save is not allowed to use Bluetooth. Allow it in Settings, under ESO Save, then try again.")
    case .unsupported:
      fail("This iPad has no Bluetooth that ESO Save can use.")
    default:
      break
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    found = true
    let r = RSSI.intValue
    if board == nil || r > bestRssi {
      board = peripheral
      bestRssi = r
    }
    if pickTimer == nil {
      // a moment for every board in range to answer: the nearest one is the one taken
      pickTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
        guard let me = self, me.done != nil, let b = me.board, let c = me.central else { return }
        c.stopScan()
        b.delegate = me
        c.connect(b, options: nil)
      }
    }
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices([BoardPuller.svc])
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    fail("The gateway was found but would not connect. Try again.")
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    fail("The gateway let go before it had handed everything over. Try again.")
  }

  // ---- asking it
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard let s = (peripheral.services ?? []).first(where: { $0.uuid == BoardPuller.svc }) else {
      fail("That device is not an ESO Save gateway.")
      return
    }
    peripheral.discoverCharacteristics([BoardPuller.info, BoardPuller.ctrl, BoardPuller.data], for: s)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    for ch in service.characteristics ?? [] {
      if ch.uuid == BoardPuller.info { peripheral.readValue(for: ch) }
      else if ch.uuid == BoardPuller.ctrl { ctrlCh = ch }
      else if ch.uuid == BoardPuller.data { dataCh = ch }
    }
    guard let d = dataCh, ctrlCh != nil else {
      fail("The gateway's program is not one this version of ESO Save knows.")
      return
    }
    peripheral.setNotifyValue(true, for: d)
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
    guard characteristic.uuid == BoardPuller.data, characteristic.isNotifying else { return }
    notifyOn = true
    ask(peripheral)
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    if characteristic.uuid == BoardPuller.info {
      if let v = characteristic.value { infoText = String(data: v, encoding: .utf8) ?? "" }
      infoRead = true                       // read, or could not be: either way the asking goes on
      ask(peripheral)
      return
    }
    guard let v = characteristic.value else { return }
    if characteristic.uuid == BoardPuller.data {
      feed([UInt8](v), name: peripheral.name ?? "")
    }
  }

  // Asked once, when the board's line about itself has been read and its pieces can be heard. A
  // board whose program knows about whole reports says "keep=" in that line: it is told which is
  // wanted from now on (02 whole, 03 vitals only) and then asked for the newest (04 whole, 01 its
  // vitals). An older board is only ever asked for the vitals.
  private func ask(_ peripheral: CBPeripheral) {
    guard notifyOn, infoRead, !asked, let c = ctrlCh else { return }
    asked = true
    if infoText.contains("keep=") {
      wholeMode = whole
      peripheral.writeValue(Data([whole ? 0x02 : 0x03]), for: c, type: .withResponse)
      peripheral.writeValue(Data([whole ? 0x04 : 0x01]), for: c, type: .withResponse)
    } else {
      peripheral.writeValue(Data([0x01]), for: c, type: .withResponse)
    }
  }

  // a piece of the whole report did not come: the board is asked to go back to it (05), not more
  // often than every half second, since pieces already on their way keep arriving meanwhile
  private func again() {
    guard let b = board, let c = ctrlCh, Date().timeIntervalSince(lastAsk) > 0.5 else { return }
    lastAsk = Date()
    b.writeValue(Data([0x05, UInt8(next & 0xff), UInt8((next >> 8) & 0xff)]), for: c, type: .withResponse)
  }

  // ---- putting it back together: a piece out of turn, a size or a check that does not match, is
  // a failure, never a guess
  private func u32(_ b: [UInt8], _ o: Int) -> UInt32 {
    return UInt32(b[o]) | (UInt32(b[o + 1]) << 8) | (UInt32(b[o + 2]) << 16) | (UInt32(b[o + 3]) << 24)
  }

  private func feed(_ b: [UInt8], name: String) {
    guard let kind = b.first else { return }
    if kind == 0x7f {
      let why = b.count > 1 ? b[1] : 0
      fail(why == 1 ? "The gateway holds no transmission yet. Send the vitals from the monitor first."
        : why == 3 ? "The gateway is still receiving from the monitor. Wait until the monitor says it has finished sending, then try again."
        : "The gateway could not send it. Try again.")
      return
    }
    if kind == 0x01 && b.count >= 13 {
      started = true
      headId = u32(b, 1)
      headSize = u32(b, 5)
      headCrc = u32(b, 9)
      file = Data()
      file.reserveCapacity(Int(headSize))
      next = 0
      lastPiece = Date()
      if wholeMode && watch == nil {
        // a whole report takes as long as it takes: what ends it is the pieces stopping, not the clock
        timer?.invalidate()
        watch = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
          guard let me = self else { return }
          if Date().timeIntervalSince(me.lastPiece) > 10 { me.fail("The gateway stopped part way: \(me.file.count) of \(me.headSize) bytes came across. Try again.") }
        }
      }
      return
    }
    if !started { return }
    if kind == 0x02 && b.count >= 3 {
      let n = Int(b[1]) | (Int(b[2]) << 8)
      if n != next {
        if !wholeMode {
          fail("A piece went missing on the way from the gateway. Try again.")
          return
        }
        if n > next { again() }             // one before it did not come; an earlier one coming twice is passed over
        return
      }
      next += 1
      lastPiece = Date()
      if b.count > 3 { file.append(contentsOf: b[3...]) }
      if wholeMode && Date().timeIntervalSince(lastSaid) > 0.25 {
        lastSaid = Date()
        progress(file.count, Int(headSize))
      }
      return
    }
    if kind == 0x03 && b.count >= 3 {
      let n = Int(b[1]) | (Int(b[2]) << 8)
      if n != next || file.count != Int(headSize) {
        if wholeMode && file.count < Int(headSize) {
          lastAsk = Date.distantPast
          again()                           // the last pieces did not come: the board waits a few seconds for this
          return
        }
        fail("Only \(file.count) of \(headSize) bytes came across from the gateway. Try again.")
        return
      }
      if BoardPuller.crc32(file) != headCrc {
        fail("What came across does not match what the gateway sent. Try again.")
        return
      }
      if wholeMode { progress(file.count, Int(headSize)) }
      finish(["name": name, "info": infoText, "id": Int(headId), "size": file.count, "whole": wholeMode, "file": file.base64EncodedString()], nil)
    }
  }

  static func crc32(_ d: Data) -> UInt32 {
    var c: UInt32 = 0xffffffff
    for byte in d {
      c ^= UInt32(byte)
      for _ in 0..<8 {
        let mask: UInt32 = (c & 1) == 1 ? 0xedb88320 : 0
        c = (c >> 1) ^ mask
      }
    }
    return ~c
  }
}
