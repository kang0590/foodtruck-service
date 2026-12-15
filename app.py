from flask import Flask, render_template, request, jsonify, g, Response
import pymysql
import os
import hmac
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

app = Flask(__name__)

# =====================================
# AWS RDS 설정
# =====================================

DB_HOST = os.environ["DB_HOST"]
DB_USER = os.environ["DB_USER"]
DB_PASSWORD = os.environ["DB_PASSWORD"]
DB_NAME = os.environ.get("DB_NAME", "foodtruck")
DB_PORT = int(os.environ.get("DB_PORT", "3306"))

ADMIN_ID = "admin"
ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]

KST = ZoneInfo("Asia/Seoul")


# =====================================
# 한국 시간
# =====================================

def now_kst():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def today_kst():
    return datetime.now(KST).strftime("%Y-%m-%d")


def get_date_range():
    date = request.args.get("date", today_kst())
    start = datetime.strptime(date, "%Y-%m-%d")
    end = start + timedelta(days=1)
    return start, end


# =====================================
# 데이터베이스 연결
# =====================================

def get_db():
    if "db" not in g:
        g.db = pymysql.connect(
            host=DB_HOST,
            user=DB_USER,
            password=DB_PASSWORD,
            database=DB_NAME,
            port=DB_PORT,
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor,
            connect_timeout=10,
            read_timeout=15,
            write_timeout=15,
            autocommit=False
        )

    return g.db


@app.teardown_appcontext
def close_db(error=None):
    db = g.pop("db", None)

    if db is not None:
        db.close()


# =====================================
# 데이터베이스 초기 설정
# =====================================

def init_db():
    db = get_db()

    with db.cursor() as cursor:

        # 메뉴 테이블
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS menus (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                price INT NOT NULL,
                description VARCHAR(255) NOT NULL,
                emoji VARCHAR(20) NOT NULL,
                sold_out BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        # 기존 메뉴 테이블에 삭제 관리 컬럼 추가
        cursor.execute("""
            SELECT COUNT(*) AS cnt
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'menus'
              AND COLUMN_NAME = 'is_active'
        """)

        if cursor.fetchone()["cnt"] == 0:
            cursor.execute("""
                ALTER TABLE menus
                ADD COLUMN is_active BOOLEAN
                NOT NULL DEFAULT TRUE
            """)

        # 주문 테이블
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                id INT AUTO_INCREMENT PRIMARY KEY,
                order_type ENUM('모바일', '현장') NOT NULL,
                status ENUM('접수', '조리 중', '완료')
                    NOT NULL DEFAULT '접수',
                total_price INT NOT NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                INDEX idx_created_at (created_at)
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        # 주문 상세 테이블
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS order_items (
                id INT AUTO_INCREMENT PRIMARY KEY,
                order_id INT NOT NULL,
                menu_id INT NOT NULL,
                quantity INT NOT NULL,
                unit_price INT NOT NULL,
                FOREIGN KEY (order_id)
                    REFERENCES orders(id),
                FOREIGN KEY (menu_id)
                    REFERENCES menus(id)
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        # 영업 상태 테이블
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS store_settings (
                id INT PRIMARY KEY,
                is_open BOOLEAN NOT NULL DEFAULT TRUE
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            INSERT IGNORE INTO store_settings
            (id, is_open)
            VALUES (1, TRUE)
        """)

        # 최초 실행 시에만 기본 메뉴 생성
        cursor.execute("SELECT COUNT(*) AS cnt FROM menus")

        if cursor.fetchone()["cnt"] == 0:

            default_menus = [
                (
                    "불고기버거",
                    6000,
                    "달콤한 불고기 소스와 두툼한 패티",
                    "🍔"
                ),
                (
                    "치즈버거",
                    5500,
                    "고소한 치즈와 육즙 가득한 패티",
                    "🧀"
                ),
                (
                    "감자튀김",
                    3000,
                    "바삭하고 고소한 감자튀김",
                    "🍟"
                ),
                (
                    "콜라",
                    2000,
                    "시원하고 청량한 탄산음료",
                    "🥤"
                )
            ]

            cursor.executemany("""
                INSERT INTO menus
                (name, price, description, emoji)
                VALUES (%s, %s, %s, %s)
            """, default_menus)

    db.commit()


# =====================================
# 운영자 인증
# =====================================

@app.before_request
def check_admin():

    if (
        request.path == "/admin"
        or request.path.startswith("/api/admin/")
    ):

        auth = request.authorization

        if (
            not ADMIN_PASSWORD
            or not auth
            or auth.type != "basic"
            or auth.username != ADMIN_ID
            or not hmac.compare_digest(
                (auth.password or "").encode("utf-8"),
                ADMIN_PASSWORD.encode("utf-8")
            )
        ):
            return Response(
                "운영자 인증이 필요합니다.",
                status=401,
                headers={
                    "WWW-Authenticate":
                    'Basic realm="FoodTruck Admin"'
                }
            )


# =====================================
# 화면 연결
# =====================================

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/admin")
def admin():
    return render_template("admin.html")


# =====================================
# 영업 상태 조회
# =====================================

@app.route("/api/store", methods=["GET"])
def get_store_status():

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT is_open
            FROM store_settings
            WHERE id = 1
        """)

        store = cursor.fetchone()

    return jsonify({
        "is_open": bool(store and store["is_open"])
    })


# =====================================
# 영업 시작 및 종료
# =====================================

@app.route("/api/admin/store", methods=["PATCH"])
def change_store_status():

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    is_open = data.get("is_open")

    if type(is_open) is not bool:
        return jsonify({
            "error": "잘못된 영업 상태입니다."
        }), 400

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            UPDATE store_settings
            SET is_open = %s
            WHERE id = 1
        """, (int(is_open),))

    db.commit()

    return jsonify({
        "message": "영업을 시작했습니다."
        if is_open else "영업을 종료했습니다.",
        "is_open": is_open
    })


# =====================================
# 메뉴 조회
# =====================================

@app.route("/api/menus", methods=["GET"])
def get_menus():

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT *
            FROM menus
            WHERE is_active = 1
            ORDER BY id ASC
        """)

        menus = cursor.fetchall()

    for menu in menus:
        menu["sold_out"] = bool(menu["sold_out"])
        menu["is_active"] = bool(menu["is_active"])

    return jsonify(menus)


# =====================================
# 메뉴 추가
# =====================================

@app.route("/api/admin/menus", methods=["POST"])
def add_menu():

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    name = data.get("name", "")
    description = data.get("description", "")
    price = data.get("price")
    emoji = data.get("emoji", "🍽️")

    if not all(
        isinstance(value, str)
        for value in [name, description, emoji]
    ):
        return jsonify({
            "error": "입력값을 확인해주세요."
        }), 400

    name = name.strip()
    description = description.strip()
    emoji = emoji.strip() or "🍽️"

    if not name or len(name) > 30:
        return jsonify({
            "error": "메뉴명은 1~30자로 입력해주세요."
        }), 400

    if type(price) is not int or not 1 <= price <= 1000000:
        return jsonify({
            "error": "가격을 올바르게 입력해주세요."
        }), 400

    if len(description) > 100:
        return jsonify({
            "error": "설명은 100자 이하로 입력해주세요."
        }), 400

    if len(emoji) > 20:
        return jsonify({
            "error": "이모지가 너무 깁니다."
        }), 400

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT id
            FROM store_settings
            WHERE id = 1
            FOR UPDATE
        """)

        cursor.fetchone()

        cursor.execute("""
            SELECT id, name
            FROM menus
            WHERE is_active = 1
            FOR UPDATE
        """)

        active_menus = cursor.fetchall()

        if len(active_menus) >= 5:
            db.rollback()

            return jsonify({
                "error": "메뉴는 최대 5개까지 등록할 수 있습니다."
            }), 400

        if any(
            menu["name"] == name
            for menu in active_menus
        ):
            db.rollback()

            return jsonify({
                "error": "이미 등록된 메뉴입니다."
            }), 400

        cursor.execute("""
            INSERT INTO menus
            (
                name,
                price,
                description,
                emoji,
                sold_out,
                is_active
            )
            VALUES (%s, %s, %s, %s, 0, 1)
        """, (
            name,
            price,
            description,
            emoji
        ))

        menu_id = cursor.lastrowid

    db.commit()

    return jsonify({
        "message": "메뉴가 추가되었습니다.",
        "menu_id": menu_id
    }), 201


# =====================================
# 메뉴 삭제
# =====================================

@app.route(
    "/api/admin/menus/<int:menu_id>",
    methods=["DELETE"]
)
def delete_menu(menu_id):

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT id
            FROM store_settings
            WHERE id = 1
            FOR UPDATE
        """)

        cursor.fetchone()

        cursor.execute("""
            SELECT id
            FROM menus
            WHERE is_active = 1
            FOR UPDATE
        """)

        menus = cursor.fetchall()

        if not any(menu["id"] == menu_id for menu in menus):
            db.rollback()

            return jsonify({
                "error": "존재하지 않는 메뉴입니다."
            }), 404

        if len(menus) <= 3:
            db.rollback()

            return jsonify({
                "error": "최소 3개의 메뉴를 유지해야 합니다."
            }), 400

        # 주문 이력을 보존하기 위한 논리 삭제
        cursor.execute("""
            UPDATE menus
            SET is_active = 0,
                sold_out = 1
            WHERE id = %s
        """, (menu_id,))

    db.commit()

    return jsonify({
        "message": "메뉴가 삭제되었습니다."
    })


# =====================================
# 메뉴 품절 처리
# =====================================

@app.route(
    "/api/admin/menus/<int:menu_id>/sold-out",
    methods=["PATCH"]
)
def change_sold_out(menu_id):

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    sold_out = data.get("sold_out")

    if type(sold_out) is not bool:
        return jsonify({
            "error": "품절 상태를 확인해주세요."
        }), 400

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT id
            FROM menus
            WHERE id = %s
            AND is_active = 1
            FOR UPDATE
        """, (menu_id,))

        if not cursor.fetchone():
            db.rollback()

            return jsonify({
                "error": "존재하지 않는 메뉴입니다."
            }), 404

        cursor.execute("""
            UPDATE menus
            SET sold_out = %s
            WHERE id = %s
        """, (int(sold_out), menu_id))

    db.commit()

    return jsonify({
        "message": "메뉴 상태가 변경되었습니다.",
        "sold_out": sold_out
    })


# =====================================
# 주문 생성
# =====================================

def create_order(order_type):

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 주문 요청입니다."
        }), 400

    items = data.get("items")

    if not isinstance(items, list) or not items:
        return jsonify({
            "error": "메뉴를 선택해주세요."
        }), 400

    if len(items) > 5:
        return jsonify({
            "error": "메뉴 종류를 확인해주세요."
        }), 400

    db = get_db()

    try:

        selected = {}
        total_price = 0
        order_items = []

        for item in items:

            if not isinstance(item, dict):
                raise ValueError("잘못된 주문 정보입니다.")

            menu_id = item.get("menu_id")
            quantity = item.get("quantity")

            if (
                type(menu_id) is not int
                or not 1 <= menu_id <= 2147483647
            ):
                raise ValueError("잘못된 메뉴 번호입니다.")

            if (
                type(quantity) is not int
                or not 1 <= quantity <= 99
            ):
                raise ValueError("수량은 1~99개여야 합니다.")

            if menu_id in selected:
                raise ValueError("중복된 메뉴입니다.")

            selected[menu_id] = quantity

        with db.cursor() as cursor:

            # 영업 상태 확인
            cursor.execute("""
                SELECT is_open
                FROM store_settings
                WHERE id = 1
                FOR UPDATE
            """)

            store = cursor.fetchone()

            if not store or not store["is_open"]:
                raise ValueError("현재 영업이 종료되었습니다.")

            # 판매 여부 및 품절 확인
            for menu_id in sorted(selected):

                quantity = selected[menu_id]

                cursor.execute("""
                    SELECT *
                    FROM menus
                    WHERE id = %s
                    AND is_active = 1
                    FOR UPDATE
                """, (menu_id,))

                menu = cursor.fetchone()

                if not menu:
                    raise ValueError(
                        "판매가 중단된 메뉴입니다."
                    )

                if menu["sold_out"]:
                    raise ValueError(
                        f'{menu["name"]} 메뉴는 품절입니다.'
                    )

                price = menu["price"]

                total_price += price * quantity

                order_items.append((
                    menu_id,
                    quantity,
                    price
                ))

            current_time = now_kst()

            # 주문 등록
            cursor.execute("""
                INSERT INTO orders
                (
                    order_type,
                    status,
                    total_price,
                    created_at,
                    updated_at
                )
                VALUES (%s, %s, %s, %s, %s)
            """, (
                order_type,
                "접수",
                total_price,
                current_time,
                current_time
            ))

            order_id = cursor.lastrowid

            # 주문 상세 등록
            for menu_id, quantity, price in order_items:

                cursor.execute("""
                    INSERT INTO order_items
                    (
                        order_id,
                        menu_id,
                        quantity,
                        unit_price
                    )
                    VALUES (%s, %s, %s, %s)
                """, (
                    order_id,
                    menu_id,
                    quantity,
                    price
                ))

        db.commit()

        return jsonify({
            "message": "주문이 접수되었습니다.",
            "order_id": order_id,
            "status": "접수",
            "total_price": total_price
        }), 201

    except ValueError as error:

        db.rollback()

        return jsonify({
            "error": str(error)
        }), 400

    except pymysql.MySQLError:

        db.rollback()
        app.logger.exception("주문 저장 실패")

        return jsonify({
            "error": "주문 저장에 실패했습니다."
        }), 500


# =====================================
# 모바일 주문
# =====================================

@app.route("/api/orders", methods=["POST"])
def mobile_order():
    return create_order("모바일")


# =====================================
# 현장 주문
# =====================================

@app.route("/api/admin/orders", methods=["POST"])
def offline_order():
    return create_order("현장")


# =====================================
# 주문 상세 조회
# =====================================

def get_order_detail(order):

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT
                menus.name,
                menus.emoji,
                order_items.quantity,
                order_items.unit_price
            FROM order_items
            JOIN menus
                ON order_items.menu_id = menus.id
            WHERE order_items.order_id = %s
            ORDER BY order_items.id ASC
        """, (order["id"],))

        order["items"] = cursor.fetchall()

    order["created_at"] = order["created_at"].strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    order["updated_at"] = order["updated_at"].strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    return order


# =====================================
# 손님 주문번호 조회
# =====================================

@app.route("/api/orders/<int:order_id>")
def get_order(order_id):

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT *
            FROM orders
            WHERE id = %s
        """, (order_id,))

        order = cursor.fetchone()

    if not order:
        return jsonify({
            "error": "해당 주문번호가 없습니다."
        }), 404

    return jsonify(get_order_detail(order))


# =====================================
# 운영자 주문 내역 조회
# =====================================

@app.route("/api/admin/orders", methods=["GET"])
def get_admin_orders():

    try:
        start_date, end_date = get_date_range()

    except (ValueError, OverflowError):
        return jsonify({
            "error": "날짜를 확인해주세요."
        }), 400

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT *
            FROM orders
            WHERE created_at >= %s
            AND created_at < %s
            ORDER BY id ASC
        """, (start_date, end_date))

        orders = cursor.fetchall()

    return jsonify([
        get_order_detail(order)
        for order in orders
    ])


# =====================================
# 주문 상태 변경
# =====================================

@app.route(
    "/api/admin/orders/<int:order_id>/status",
    methods=["PATCH"]
)
def change_order_status(order_id):

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    new_status = data.get("status")

    if new_status not in ["조리 중", "완료"]:
        return jsonify({
            "error": "잘못된 주문 상태입니다."
        }), 400

    previous_status = {
        "조리 중": "접수",
        "완료": "조리 중"
    }

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            UPDATE orders
            SET status = %s,
                updated_at = %s
            WHERE id = %s
            AND status = %s
        """, (
            new_status,
            now_kst(),
            order_id,
            previous_status[new_status]
        ))

        if cursor.rowcount == 0:
            db.rollback()

            return jsonify({
                "error": "주문 상태가 이미 변경되었거나 주문이 없습니다."
            }), 409

    db.commit()

    return jsonify({
        "message": "주문 상태가 변경되었습니다.",
        "order_id": order_id,
        "status": new_status
    })


# =====================================
# 메뉴별 판매량 및 판매금액
# =====================================

@app.route("/api/admin/sales", methods=["GET"])
def get_sales():

    try:
        start_date, end_date = get_date_range()

    except (ValueError, OverflowError):
        return jsonify({
            "error": "날짜를 확인해주세요."
        }), 400

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            SELECT
                m.id,
                m.name,
                m.emoji,
                SUM(oi.quantity) AS quantity,
                SUM(oi.quantity * oi.unit_price) AS amount

            FROM order_items oi

            JOIN orders o
                ON oi.order_id = o.id

            JOIN menus m
                ON oi.menu_id = m.id

            WHERE o.created_at >= %s
              AND o.created_at < %s
              AND o.status = '완료'

            GROUP BY m.id, m.name, m.emoji

            ORDER BY quantity DESC, m.id ASC

        """, (start_date, end_date))

        sales = cursor.fetchall()

        cursor.execute("""
            SELECT COUNT(*) AS cnt
            FROM orders
            WHERE created_at >= %s
              AND created_at < %s
              AND status = '완료'
        """, (start_date, end_date))

        completed_count = cursor.fetchone()["cnt"]

    for item in sales:
        item["quantity"] = int(item["quantity"])
        item["amount"] = int(item["amount"])

    return jsonify({
        "sales": sales,
        "completed_count": completed_count,
        "total_quantity": sum(
            item["quantity"] for item in sales
        ),
        "total_amount": sum(
            item["amount"] for item in sales
        )
    })


# =====================================
# 서버 상태 조회
# =====================================

@app.route("/health")
@app.route("/api/health")
def health():

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("SELECT 1")
        cursor.fetchone()

    return jsonify({
        "status": "OK",
        "database": "MySQL connected",
        "time": now_kst()
    })


# =====================================
# 데이터베이스 오류 처리
# =====================================

@app.errorhandler(pymysql.MySQLError)
def database_error(error):

    app.logger.exception("MySQL 처리 오류")

    return jsonify({
        "error": "데이터베이스 처리에 실패했습니다."
    }), 503


# =====================================
# 서버 실행
# =====================================

if __name__ == "__main__":

    with app.app_context():
        init_db()

    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False
    )