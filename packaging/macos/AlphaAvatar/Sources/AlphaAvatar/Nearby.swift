#if canImport(AppKit)
import Foundation
import HostCore

/// The App window's browse of this network (`NearbyPort`, KD-63): the DNS-SD browse it shares
/// with the iOS App (Shared/Discovery.swift), each change of what a browse found handed to `found`,
/// which the application sends to the App page. Candidates only: nothing found is trusted or
/// fetched here.
struct NearbyBrowsing: NearbyPort {
    let found: @Sendable (NearbyEvent) -> Void

    func browse(id: String) {
        Discovery.browse(id: id, told: found)
    }

    func end(id: String) {
        Discovery.end(id: id)
    }
}
#endif
