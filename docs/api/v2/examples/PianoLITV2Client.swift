// UIKit-compatible connection example. Add to the NEW app target only.
// Keep the existing login screen. Replace its network call with signIn(),
// then fetch discover(). Store no password or bearer credential in UserDefaults.
import Foundation
import CoreGraphics
import CryptoKit
import Security

struct V2User: Codable, Sendable {
    let id: String
    let first_name: String
    let last_name: String
}

struct V2Session: Codable, Sendable {
    let access_token: String
    let token_type: String
    let expires_at: String
    let user: V2User
}

struct V2Envelope<T: Decodable>: Decodable {
    let data: T
}

struct V2Failure: Decodable, Sendable {
    struct Detail: Decodable, Sendable {
        let code: String
        let message: String
        let fields: [String: [String]]?
    }
    let error: Detail
}

enum V2ClientError: Error {
    case signInRequired
    case http(Int, V2Failure?)
    case keychain(OSStatus)
    case invalidResponse
    case rateLimited(retryAfter: TimeInterval?)
}

struct V2FavoriteFolder: Decodable, Sendable {
    let id: String
    let name: String
    let piece_count: Int
    let color, revision: String? // included on mutations, omitted by the picker
    let has_piece: Bool? // nil only when creating without a selected piece
}

struct V2FavoriteFolderList: Decodable, Sendable {
    let piece_id: String
    let is_favorited: Bool
    let favorite_folder_ids: [String]
    let folders: [V2FavoriteFolder]
    let can_create_folder: Bool
}

struct V2FavoriteFolderChange: Decodable, Sendable {
    let piece_id: String?
    let is_favorited: Bool?
    let favorite_folder_ids: [String]
    let folder: V2FavoriteFolder
    let can_create_folder: Bool
}

struct V2Target: Decodable, Sendable {
    let kind: String
    let id: String?
    let query: String?
    let web_url: URL
}

struct V2Composer: Decodable, Sendable {
    struct Country: Decodable, Sendable {
        let id: String
        let name: String
        let flag_code: String?
    }
    let id: String
    let name: String
    let short_name: String
    let portrait_url: URL
    let biography: String
    let curiosity: String?
    let piece_count: Int
    let target: V2Target
    let lifespan: String?
    let born_year: Int?
    let died_year: Int?
    let country: Country?
}

struct V2Piece: Decodable, Sendable {
    struct Media: Decodable, Sendable {
        let performance: Bool
        let synthesia: Bool
        let tutorial: Bool
        let audio: Bool
        let score: Bool
    }
    let id: String
    let title: String
    let featured_title: String
    let subtitle: String
    let catalogue: String
    let composer: V2Composer
    let artwork_url: URL
    let difficulty: String?
    let is_new: Bool
    let is_free_pick: Bool
    let duration_seconds: Int?
    let media: Media
    let target: V2Target
    // Availability and is_free_pick are display metadata, not playback grants.
}

// The wire object is flat. Reuse the Discover decoder for its standard fields.
struct V2LibraryPiece: Decodable, Sendable {
    let piece: V2Piece
    let preview_title: String
    let display_title: String
    let level_label: String?
    let level_color: String?
    let is_favorited: Bool
    let favorite_folder_ids: [String]
    let can_play_audio: Bool
    let can_include_in_escore: Bool
    let escore_exclusion: String?

    private enum Keys: CodingKey {
        case preview_title, display_title, level_label, level_color
        case is_favorited, favorite_folder_ids, can_play_audio, can_include_in_escore, escore_exclusion
    }

    init(from decoder: Decoder) throws {
        piece = try V2Piece(from: decoder)
        let data = try decoder.container(keyedBy: Keys.self)
        preview_title = try data.decode(String.self, forKey: .preview_title)
        display_title = try data.decode(String.self, forKey: .display_title)
        level_label = try data.decodeIfPresent(String.self, forKey: .level_label)
        level_color = try data.decodeIfPresent(String.self, forKey: .level_color)
        is_favorited = try data.decode(Bool.self, forKey: .is_favorited)
        favorite_folder_ids = try data.decode([String].self, forKey: .favorite_folder_ids)
        can_play_audio = try data.decode(Bool.self, forKey: .can_play_audio)
        can_include_in_escore = try data.decode(Bool.self, forKey: .can_include_in_escore)
        escore_exclusion = try data.decodeIfPresent(String.self, forKey: .escore_exclusion)
    }
}

struct V2MyPieces: Decodable, Sendable {
    let folder_count, piece_count: Int
    let can_create_folder: Bool
    let default_folder_color: String
    let folders: [V2MyFolder]
}

struct V2MyFolder: Decodable, Sendable {
    let id, name, color, revision: String
    let updated_at: String?
    let piece_count: Int
    let can_edit, can_delete, can_add_piece, can_reorder, can_play_all, can_create_escore: Bool
    let pieces: [V2LibraryPiece]
    let escore_defaults: V2EscoreDraft
}

struct V2FolderResult: Decodable, Sendable {
    let folder: V2MyFolder
}

struct V2FolderDeleted: Decodable, Sendable {
    let deleted_folder_id: String
    let folder_count, piece_count: Int
    let can_create_folder: Bool
}

struct V2MyPiecesSuggestions: Decodable, Sendable {
    let personalization_enabled: Bool
    let piece_count: Int
    let pieces: [V2LibraryPiece]
}

// Begin with a copy of folder.escore_defaults. Use the confirmed selection order.
struct V2EscoreDraft: Codable, Sendable {
    var title, subtitle, comment, bottom_text, color, edition_notes, cover_style, page_size: String
    var title_page, page_numbers, composer_names, include_edition, blank_pages: Bool
    var piece_ids: [String]?
    var preview: Bool?
}

struct V2FolderEscore: Decodable, Sendable {
    struct Entry: Decodable, Sendable {
        let id, title, composer: String
        let pages, start: Int
    }
    struct Sections: Decodable, Sendable {
        let cover, title, index, edition, blank: Int
    }
    let download_url: URL
    let filename, expires_at: String
    let preview: Bool
    let pages: Int
    let entries: [Entry]
    let sections: Sections
}

struct V2Collection: Decodable, Sendable {
    let id: String
    let title: String
    let subtitle: String?
    let artwork_url: URL
    let piece_count: Int
    let featured_badge: String?
    let access: String
    let description: String? // Included only on detail; may be null.
}

struct V2CollectionCatalog: Decodable, Sendable {
    let featured_collection_id: String?
    let collections: [V2Collection]
    // Optional so the same decoder can read fixtures from the original handoff.
    let book_series: [V2CollectionBookSeries]?
    let suggested_collection_ids: [String]?
    let categories: [V2CollectionCategory]?
}

struct V2CollectionBookSeries: Decodable, Sendable {
    let id: String
    let title: String
    let books: [V2CollectionBook]
}

struct V2CollectionBook: Decodable, Sendable {
    let id: String
    let number: Int
    let title: String
    let level: String
    let cover_url: URL
    let availability: String
    let detail_url: URL?
}

struct V2CollectionCategory: Decodable, Sendable {
    let id: String
    let label: String
    let collection_ids: [String]
}

struct V2CollectionDetail: Decodable, Sendable {
    let collection: V2Collection
    let pieces: [V2Piece]
}

struct V2Level: Decodable, Sendable {
    let id: String
    let title: String
    let number: Int
    let piece_count: Int
    let target: V2Target
}

enum V2Item: Decodable, Sendable {
    case piece(V2Piece)
    case composer(V2Composer)
    case unsupported
    private enum CodingKeys: String, CodingKey { case kind }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        switch try values.decode(String.self, forKey: .kind) {
        case "piece": self = .piece(try V2Piece(from: decoder))
        case "composer": self = .composer(try V2Composer(from: decoder))
        default: self = .unsupported
        }
    }
}

struct V2Discover: Decodable, Sendable {
    struct Section: Decodable, Sendable {
        struct Group: Decodable, Sendable {
            let id: String
            let label: String
            let items: [V2Level]
        }
        let id: String
        let kind: String
        let title: String
        let subtitle: String?
        let items: [V2Item]?
        let groups: [Group]?
        let default_group: String?
        let action: V2Target?
        let featured_composer: V2Composer?
        private enum CodingKeys: String, CodingKey {
            case id, kind, title, subtitle, items, groups, default_group, action, featured_composer
        }
        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            id = try fields.decode(String.self, forKey: .id)
            kind = try fields.decode(String.self, forKey: .kind)
            let supported = ["featured_piece", "portrait_rail", "compact_piece_rail", "artwork_piece_rail",
                             "personalized_piece_rail", "composer_feature", "highlight_rail", "level_selector"]
            guard supported.contains(kind) else {
                title = ""; subtitle = nil; items = nil; groups = nil
                default_group = nil; action = nil; featured_composer = nil
                return
            }
            title = try fields.decode(String.self, forKey: .title)
            subtitle = try fields.decodeIfPresent(String.self, forKey: .subtitle)
            items = try fields.decodeIfPresent([V2Item].self, forKey: .items)
            groups = try fields.decodeIfPresent([Group].self, forKey: .groups)
            default_group = try fields.decodeIfPresent(String.self, forKey: .default_group)
            action = try fields.decodeIfPresent(V2Target.self, forKey: .action)
            featured_composer = try fields.decodeIfPresent(V2Composer.self, forKey: .featured_composer)
        }
    }
    let sections: [Section]
    // Render by kind/id, never row position. Skip unknown kinds.
}

struct V2ExploreResultsTarget: Decodable, Sendable {
    enum Scope: String, Decodable, Sendable { case catalogue, highlights }
    let kind: String
    let scope: Scope
    let tag_ids: [String]
    let label: String?
}

struct V2ExploreFacet: Decodable, Sendable {
    let id: String
    let name: String
    let piece_count: Int
    let artwork_url: URL?
    let target: V2ExploreResultsTarget
}

struct V2ExploreCategory: Decodable, Sendable {
    let id: String
    let name: String
    let tags: [V2ExploreFacet]
}

struct V2ExploreOriginal: Decodable, Sendable {
    let id: String
    let title: String
    let description: String?
    let artwork_url: URL?
    let target: V2Target
}

struct V2ExploreHarmony: Decodable, Sendable {
    struct Target: Decodable, Sendable {
        let kind: String
        let piece_id: String
        let video_id: String
    }
    let id: String
    let title: String
    let composer: V2Composer
    let description: String?
    let artwork_url: URL
    let access: V2PieceDetail.Access
    let target: Target
}

enum V2ExploreItem: Decodable, Sendable {
    case category(V2ExploreCategory)
    case piece(V2Piece)
    case original(V2ExploreOriginal)
    case period(V2ExploreFacet)
    case level(V2ExploreFacet)
    case composer(V2Composer)
    case harmony(V2ExploreHarmony)
    case unsupported

    private enum CodingKeys: String, CodingKey { case kind }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        switch try values.decode(String.self, forKey: .kind) {
        case "category": self = .category(try V2ExploreCategory(from: decoder))
        case "piece": self = .piece(try V2Piece(from: decoder))
        case "original": self = .original(try V2ExploreOriginal(from: decoder))
        case "period": self = .period(try V2ExploreFacet(from: decoder))
        case "level": self = .level(try V2ExploreFacet(from: decoder))
        case "composer": self = .composer(try V2Composer(from: decoder))
        case "harmony_lesson": self = .harmony(try V2ExploreHarmony(from: decoder))
        default: self = .unsupported
        }
    }
}

struct V2Explore: Decodable, Sendable {
    struct Section: Decodable, Sendable {
        let id: String
        let kind: String
        let title: String
        let items: [V2ExploreItem]
        let action: V2ExploreResultsTarget?
    }
    let sections: [Section]
}

struct V2ExplorePieces: Decodable, Sendable {
    let pieces: [V2Piece]
    let page: Int
    let next_page: Int?
}

// Bind queued work to the account and original PDF that opened the editor.
// accountID is a local guard only. It never goes into a request.
struct V2ScoreIdentity: Sendable {
    let accountID: String
    let pieceID: String
    let score: String
    let fingerprint: String

    init(accountID: String, detail: V2PieceDetail, originalPDF: Data) throws {
        let media = detail.media.score
        guard detail.account.annotations_supported, media.mode == "full",
              media.pdf_url != nil, let version = media.version else {
            throw V2ClientError.invalidResponse
        }
        self.accountID = accountID
        pieceID = detail.piece.id
        score = version
        fingerprint = try Self.webFingerprint(originalPDF)
    }

    // Match PDF.js 2.3.200 document.fingerprint, including PDFs without a file ID.
    static func webFingerprint(_ bytes: Data) throws -> String {
        guard let provider = CGDataProvider(data: bytes as CFData),
              let document = CGPDFDocument(provider), document.numberOfPages > 0 else {
            throw V2ClientError.invalidResponse
        }
        // The file ID array and its string pointers belong to this document.
        defer { withExtendedLifetime(document) {} }
        var identifier = Data()
        if let ids = document.fileIdentifier, CGPDFArrayGetCount(ids) > 0 {
            var first: CGPDFStringRef?
            if CGPDFArrayGetString(ids, 0, &first), let first, let raw = CGPDFStringGetBytePtr(first) {
                identifier = Data(bytes: raw, count: CGPDFStringGetLength(first))
            }
        }
        if identifier.isEmpty || identifier == Data(repeating: 0, count: 16) {
            // PDF.js uses a zero-padded 1024-byte prefix here solely as a file identifier.
            var prefix = Data(bytes.prefix(1024))
            prefix.append(Data(repeating: 0, count: 1024 - prefix.count))
            identifier = Data(Insecure.MD5.hash(data: prefix))
        }
        guard (16...64).contains(identifier.count) else { throw V2ClientError.invalidResponse }
        return identifier.map { String(format: "%02x", $0) }.joined()
    }
}

struct V2ScoreMark: Codable, Sendable {
    enum Kind: String, Codable, Sendable { case stroke, highlight, text }
    struct Point: Codable, Sendable { var x: Double; var y: Double }
    let id: String
    let type: Kind
    var page: Int
    var color: String
    // stroke and highlight
    var width: Double?
    var points: [Point]?
    // text
    var size: Double?
    var x: Double?
    var y: Double?
    var text: String?
}

struct V2ScoreAnnotations: Decodable, Sendable {
    let revision: Int
    let marks: [V2ScoreMark]
}

struct V2ScoreSave: Codable, Sendable {
    let score: String
    let fingerprint: String
    let revision: Int
    let marks: [V2ScoreMark]
}

private enum V2Keychain {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.pianolit.native.api-v2",
         kSecAttrAccount as String: "session"]
    }
    static func load() throws -> V2Session? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw V2ClientError.keychain(status) }
        guard let bytes = item as? Data else { throw V2ClientError.invalidResponse }
        return try JSONDecoder().decode(V2Session.self, from: bytes)
    }
    static func save(_ session: V2Session) throws {
        let bytes = try JSONEncoder().encode(session)
        let update = [kSecValueData as String: bytes]
        var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query
            insert[kSecValueData as String] = bytes
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(insert as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw V2ClientError.keychain(status) }
    }
    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw V2ClientError.keychain(status)
        }
    }
}

actor PianoLITV2Client {
    // Keep a fixed, verified origin. Never attach this bearer to media, web_url,
    // card.source or legacy requests. This is the deployed API, not the YAML URL.
    private let base = URL(string: "https://pianolit.com/api/v2/")!
    private let transport: URLSession
    private var session: V2Session?
    private var generation = UUID()

    init() throws {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        transport = URLSession(configuration: config, delegate: V2NoRedirects(), delegateQueue: nil)
        session = try V2Keychain.load()
    }

    func currentUser() -> V2User? { session?.user }

    func signIn(email: String, password: String) async throws -> V2User {
        generation = UUID()
        let current = generation
        session = nil
        try V2Keychain.clear()
        let body = try JSONSerialization.data(withJSONObject: ["email": email, "password": password])
        let bytes = try await send("auth/login", method: "POST", body: body, bearer: nil)
        try Task.checkCancellation()
        guard generation == current else { throw CancellationError() }
        let result = try JSONDecoder().decode(V2Envelope<V2Session>.self, from: bytes).data
        try V2Keychain.save(result)
        session = result
        return result.user // Map these identity fields into the existing UI.
    }

    func discover() async throws -> V2Discover {
        let bytes = try await authenticated("discover", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2Discover>.self, from: bytes).data
    }

    func explore() async throws -> V2Explore {
        let bytes = try await authenticated("explore", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2Explore>.self, from: bytes).data
    }

    func explorePieces(scope: V2ExploreResultsTarget.Scope = .catalogue, tagIDs: [String] = [],
                       page: Int = 1) async throws -> V2ExplorePieces {
        var query = [URLQueryItem(name: "scope", value: scope.rawValue), URLQueryItem(name: "page", value: String(page))]
        query += tagIDs.map { URLQueryItem(name: "tag_ids[]", value: $0) }
        let bytes = try await authenticated("explore/pieces", method: "GET", query: query)
        return try JSONDecoder().decode(V2Envelope<V2ExplorePieces>.self, from: bytes).data
    }

    func piece(id: String) async throws -> V2PieceDetail {
        try validateDecimalID(id)
        let bytes = try await authenticated("pieces/\(id)", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2PieceDetail>.self, from: bytes).data
    }

    func scoreAnnotations(_ identity: V2ScoreIdentity) async throws -> V2ScoreAnnotations {
        try validateDecimalID(identity.pieceID)
        guard session?.user.id == identity.accountID else { throw CancellationError() }
        let bytes = try await authenticated("pieces/\(identity.pieceID)/score/annotations", method: "GET",
            query: [URLQueryItem(name: "score", value: identity.score),
                    URLQueryItem(name: "fingerprint", value: identity.fingerprint)])
        return try JSONDecoder().decode(V2Envelope<V2ScoreAnnotations>.self, from: bytes).data
    }

    // Serialize saves per score. On a lost response retry the frozen revision and snapshot.
    func saveScoreAnnotations(_ identity: V2ScoreIdentity, revision: Int, marks: [V2ScoreMark]) async throws -> Int {
        struct Acknowledgement: Decodable { let revision: Int }
        try validateDecimalID(identity.pieceID)
        guard session?.user.id == identity.accountID else { throw CancellationError() }
        let body = try JSONEncoder().encode(V2ScoreSave(score: identity.score, fingerprint: identity.fingerprint,
            revision: revision, marks: marks))
        let bytes = try await authenticated("pieces/\(identity.pieceID)/score/annotations", method: "PUT", body: body)
        let saved = try JSONDecoder().decode(V2Envelope<Acknowledgement>.self, from: bytes).data
        guard saved.revision == revision + 1 else { throw V2ClientError.invalidResponse }
        return saved.revision
    }

    func collections() async throws -> V2CollectionCatalog {
        let bytes = try await authenticated("collections", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2CollectionCatalog>.self, from: bytes).data
    }

    func collection(id: String) async throws -> V2CollectionDetail {
        try validateDecimalID(id)
        let bytes = try await authenticated("collections/\(id)", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2CollectionDetail>.self, from: bytes).data
    }

    func recordConfirmedOpen(pieceID: String) async throws {
        try validateDecimalID(pieceID)
        _ = try await authenticated("pieces/\(pieceID)/view", method: "POST")
    }

    func myPieces() async throws -> V2MyPieces {
        let bytes = try await authenticated("my-pieces", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2MyPieces>.self, from: bytes).data
    }

    func myPiecesSuggestions() async throws -> V2MyPiecesSuggestions {
        let bytes = try await authenticated("my-pieces/suggestions", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2MyPiecesSuggestions>.self, from: bytes).data
    }

    func favoriteFolder(id: String) async throws -> V2MyFolder {
        try validateDecimalID(id)
        let bytes = try await authenticated("favorite-folders/\(id)", method: "GET")
        return try JSONDecoder().decode(V2Envelope<V2FolderResult>.self, from: bytes).data.folder
    }

    func updateFavoriteFolder(_ folder: V2MyFolder, name: String? = nil, color: String? = nil) async throws -> V2MyFolder {
        struct Patch: Encodable { let name: String?; let color: String? }
        try validateDecimalID(folder.id)
        let body = try JSONEncoder().encode(Patch(name: name, color: color))
        let bytes = try await authenticated("favorite-folders/\(folder.id)", method: "PATCH",
            body: body, revision: folder.revision)
        return try JSONDecoder().decode(V2Envelope<V2FolderResult>.self, from: bytes).data.folder
    }

    // Ask for confirmation first. Keep the revision the user actually reviewed.
    func deleteFavoriteFolder(_ folder: V2MyFolder) async throws -> V2FolderDeleted {
        try validateDecimalID(folder.id)
        let bytes = try await authenticated("favorite-folders/\(folder.id)", method: "DELETE", revision: folder.revision)
        return try JSONDecoder().decode(V2Envelope<V2FolderDeleted>.self, from: bytes).data
    }

    func reorderFavoriteFolder(_ folder: V2MyFolder, pieceIDs: [String]) async throws -> V2MyFolder {
        try validateDecimalID(folder.id)
        try pieceIDs.forEach(validateDecimalID)
        let body = try JSONEncoder().encode(["piece_ids": pieceIDs])
        let bytes = try await authenticated("favorite-folders/\(folder.id)/order", method: "PUT",
            body: body, revision: folder.revision)
        return try JSONDecoder().decode(V2Envelope<V2FolderResult>.self, from: bytes).data.folder
    }

    func createFolderEscore(_ folder: V2MyFolder, draft: V2EscoreDraft, idempotencyKey: UUID) async throws -> V2FolderEscore {
        try validateDecimalID(folder.id)
        try draft.piece_ids?.forEach(validateDecimalID)
        let bytes = try await authenticated("favorite-folders/\(folder.id)/escore", method: "POST",
            body: JSONEncoder().encode(draft), idempotencyKey: idempotencyKey, revision: folder.revision)
        return try JSONDecoder().decode(V2Envelope<V2FolderEscore>.self, from: bytes).data
    }

    // Use a fresh request without Authorization. Never log or persist the capability URL.
    func downloadFolderEscore(_ result: V2FolderEscore, accountID: String) async throws -> Data {
        let current = generation
        let url = result.download_url
        guard session?.user.id == accountID, url.scheme == "https", url.host == base.host,
              url.user == nil, url.password == nil, url.port == nil,
              url.path.hasPrefix("/api/v2/folder-escores/") else { throw V2ClientError.invalidResponse }
        let (bytes, response) = try await transport.data(from: url)
        try Task.checkCancellation()
        guard current == generation else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse else { throw V2ClientError.invalidResponse }
        if http.statusCode == 429 {
            throw V2ClientError.rateLimited(retryAfter: http.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init))
        }
        guard http.statusCode == 200, http.mimeType == "application/pdf", bytes.starts(with: "%PDF-".utf8) else {
            throw V2ClientError.http(http.statusCode, try? JSONDecoder().decode(V2Failure.self, from: bytes))
        }
        return bytes
    }

    func favoriteFolders(pieceID: String) async throws -> V2FavoriteFolderList {
        try validateDecimalID(pieceID)
        let bytes = try await authenticated("favorite-folders", method: "GET",
            query: [URLQueryItem(name: "piece_id", value: pieceID)])
        return try JSONDecoder().decode(V2Envelope<V2FavoriteFolderList>.self, from: bytes).data
    }

    func saveFavorite(folderID: String, pieceID: String) async throws -> V2FavoriteFolderChange {
        try await changeFavorite(folderID: folderID, pieceID: pieceID, method: "PUT")
    }

    func removeFavorite(folderID: String, pieceID: String) async throws -> V2FavoriteFolderChange {
        try await changeFavorite(folderID: folderID, pieceID: pieceID, method: "DELETE")
    }

    private func changeFavorite(folderID: String, pieceID: String, method: String) async throws -> V2FavoriteFolderChange {
        try validateDecimalID(folderID)
        try validateDecimalID(pieceID)
        let bytes = try await authenticated("favorite-folders/\(folderID)/pieces/\(pieceID)", method: method)
        return try JSONDecoder().decode(V2Envelope<V2FavoriteFolderChange>.self, from: bytes).data
    }

    // Keep the same UUID and payload for all retries of one submission.
    func createFavoriteFolder(name: String, pieceID: String?, idempotencyKey: UUID, color: String? = nil) async throws -> V2FavoriteFolderChange {
        struct Payload: Encodable { let name: String; let piece_id, color: String? }
        if let pieceID { try validateDecimalID(pieceID) }
        let body = try JSONEncoder().encode(Payload(name: name, piece_id: pieceID, color: color))
        let bytes = try await authenticated("favorite-folders", method: "POST", body: body,
            idempotencyKey: idempotencyKey)
        return try JSONDecoder().decode(V2Envelope<V2FavoriteFolderChange>.self, from: bytes).data
    }

    private func validateDecimalID(_ id: String) throws {
        guard !id.isEmpty, id.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }), id.first != "0" else {
            throw V2ClientError.invalidResponse
        }
    }

    func signOut() async throws {
        let credential = session?.access_token
        generation = UUID()
        session = nil
        try V2Keychain.clear()
        // Clear the UI/feed/images for this account immediately. If offline,
        // local logout still completes; server revocation has not succeeded.
        if let credential { _ = try await send("auth/logout", method: "POST", body: nil, bearer: credential) }
    }

    private func authenticated(_ path: String, method: String, body: Data? = nil,
                               query: [URLQueryItem] = [], idempotencyKey: UUID? = nil, revision: String? = nil) async throws -> Data {
        guard let credential = session?.access_token else { throw V2ClientError.signInRequired }
        let current = generation
        do {
            let bytes = try await send(path, method: method, body: body, bearer: credential,
                query: query, idempotencyKey: idempotencyKey, revision: revision)
            try Task.checkCancellation()
            guard generation == current else { throw CancellationError() }
            return bytes
        } catch V2ClientError.http(401, _) {
            if generation == current {
                generation = UUID()
                session = nil
                try V2Keychain.clear()
            }
            throw V2ClientError.signInRequired
        }
    }

    private func send(_ path: String, method: String, body: Data?, bearer: String?,
                      query: [URLQueryItem] = [], idempotencyKey: UUID? = nil, revision: String? = nil) async throws -> Data {
        guard var components = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw V2ClientError.invalidResponse
        }
        if !query.isEmpty { components.queryItems = query }
        guard let url = components.url else { throw V2ClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        request.timeoutInterval = path.hasSuffix("/escore") ? 120 : 30
        if let revision { request.setValue("\"\(revision)\"", forHTTPHeaderField: "If-Match") }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let idempotencyKey { request.setValue(idempotencyKey.uuidString, forHTTPHeaderField: "Idempotency-Key") }
        let (bytes, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw V2ClientError.invalidResponse }
        if http.statusCode == 429 {
            throw V2ClientError.rateLimited(retryAfter: http.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init))
        }
        guard (200...299).contains(http.statusCode) else {
            throw V2ClientError.http(http.statusCode, try? JSONDecoder().decode(V2Failure.self, from: bytes))
        }
        return bytes
    }
}

private final class V2NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// New piece page: let detail = try await client.piece(id: discoverCard.id)
// Render metadata for every authenticated account. Play/read a resource only
// when its mode == "full" AND its URL is non-nil. Never forward the API bearer
// to a media, purchase, timeline-source or public web URL.
struct V2PieceDetail: Decodable, Sendable {
    struct Metadata: Decodable, Sendable {
        struct Tag: Decodable, Sendable {
            let id: String
            let name: String
            let type: String?
        }
        let name: String
        let short_name: String
        let long_name: String
        let nickname: String?
        let key: String?
        let collection_name: String?
        let collection_number: String?
        let movement_number: String?
        let period: String?
        let level: String?
        let page_count_label: String?
        let composed_year: Int?
        let published_year: Int?
        let tags: [Tag]
    }
    struct About: Decodable, Sendable {
        let description: String?
        let description_fallback: String?
        let for_whom: String?
        let rankings: [String: String?]
    }
    struct Account: Decodable, Sendable {
        let is_favorited: Bool
        let favorite_writes_supported: Bool
        let annotations_supported: Bool
        let history_path: String
    }
    struct Access: Decodable, Sendable {
        let full_media: Bool
        let basis: String
    }
    struct Moment: Decodable, Sendable {
        let id: String
        let start_seconds: Double
        let end_seconds: Double?
        let title: String
        let comment: String?
    }
    struct Video: Decodable, Sendable {
        let id: String
        let title: String
        let category: String?
        let mode: String
        let url: URL?
        let moments: [Moment]
    }
    struct Media: Decodable, Sendable {
        struct Lesson: Decodable, Sendable {
            let title: String
            let videos: [Video]
        }
        struct Audio: Decodable, Sendable {
            struct Track: Decodable, Sendable {
                let kind: String
                let url: URL?
            }
            let mode: String
            let tracks: [Track]
            let moments: [Moment]
        }
        struct Score: Decodable, Sendable {
            let mode: String
            let is_public_domain: Bool
            let can_download: Bool? // Treat missing flags as denied.
            let can_print: Bool?
            let pdf_url: URL?
            let purchase_url: URL?
            let version: String?
            let editor: String?
            let publisher: String?
            let copyright: String?
        }
        let performance: Video?
        let synthesia: Video?
        let lessons: [Lesson]
        let audio: Audio
        let score: Score
    }
    struct Timeline: Decodable, Sendable {
        struct Period: Decodable, Sendable {
            let born: Int?
            let died: Int?
            let start_year: Int
            let end_year: Int
        }
        struct Event: Decodable, Sendable {
            let id: String
            let year: Int
            let date: String?
            let title: String
            let description: String
            let is_piece_milestone: Bool
            let composer_milestone: String?
            let image_url: URL?
            let source_url: URL?
            let attribution: String?
            let image_credit: String?
            let image_source_url: URL?
            let image_license: String?
            let image_license_url: URL?
        }
        let period: Period?
        let events: [Event]
    }
    struct Recommendation: Decodable, Sendable {
        let id: String
        let title: String
        let query: String?
        let web_url: URL?
        let items: [V2Piece]
    }
    struct Release: Decodable, Sendable {
        let id: String
        let thumbnail_url: URL?
        let piece: V2Piece
    }
    let piece: V2Piece
    let metadata: Metadata
    let about: About
    let account: Account
    let access: Access
    let media: Media
    let timeline: Timeline
    let recommendations: [Recommendation]
    let synthesia_releases: [Release]
    let share_url: URL
}
