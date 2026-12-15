import os
import io
import base64
import qrcode

from qrcode.image.svg import SvgPathImage
from flask import Response, render_template_string
from itsdangerous import URLSafeTimedSerializer
from itsdangerous import BadSignature, SignatureExpired


# =====================================
# QR 결제 시연 화면
# =====================================

PAYMENT_HTML = """
<!DOCTYPE html>
<html lang="ko">

<head>

<meta charset="UTF-8">

<meta name="viewport"
      content="width=device-width, initial-scale=1.0">

<title>FoodTruck | QR 결제 체험</title>

<style>

* {
    box-sizing: border-box;
}

body {
    margin: 0;
    background: #f5f6f8;
    color: #172337;
    font-family: Arial, "Malgun Gothic", sans-serif;
    padding: 25px 15px;
}

.container {
    max-width: 430px;
    margin: auto;
}

.logo {
    text-align: center;
    color: #ff6b2c;
    font-size: 27px;
    font-weight: 900;
    margin-bottom: 25px;
}

.card {
    background: white;
    padding: 28px;
    border-radius: 24px;
    text-align: center;
    box-shadow: 0 8px 25px rgba(0,0,0,0.07);
}

.demo {
    background: #ffedd5;
    color: #9a3412;
    font-size: 13px;
    font-weight: bold;
    padding: 9px 16px;
    display: inline-block;
    border-radius: 25px;
}

h2 {
    margin-bottom: 10px;
}

.order-number {
    color: #667085;
    font-size: 16px;
}

.price {
    font-size: 38px;
    font-weight: 900;
    margin: 20px 0;
}

.qr {
    width: 240px;
    max-width: 100%;
    padding: 10px;
    background: white;
    border: 2px solid #eeeeee;
    border-radius: 20px;
}

.description {
    font-size: 14px;
    color: #667085;
    line-height: 1.7;
}

button {
    width: 100%;
    padding: 17px;
    border: none;
    background: #ff6b2c;
    color: white;
    border-radius: 15px;
    font-size: 17px;
    font-weight: 800;
    cursor: pointer;
}

button:disabled {
    background: #9ca3af;
}

.notice {
    background: #fff7ed;
    color: #9a3412;
    font-size: 13px;
    padding: 15px;
    border-radius: 12px;
    margin-top: 18px;
    line-height: 1.7;
}

.back {
    display: block;
    text-decoration: none;
    background: #172337;
    color: white;
    padding: 15px;
    border-radius: 13px;
    margin-top: 18px;
    font-weight: bold;
}

.success {
    font-size: 65px;
    margin-top: 20px;
}

[hidden] {
    display: none !important;
}

</style>

</head>

<body>

<div class="container">

    <div class="logo">
        🚚 FOOD TRUCK
    </div>

    <div class="card">

        <div class="demo">
            시연 전용 · 실제 결제 없음
        </div>

        <div id="paymentSection">

            <h2>QR 결제 체험</h2>

            <div class="order-number">
                주문번호 #{{ order_id }}
            </div>

            <div class="price">
                {{ price }}원
            </div>

            <img class="qr"
                 src="data:image/svg+xml;base64,{{ qr_image }}"
                 alt="시연용 결제 QR코드">

            <p class="description">

                QR코드를 스캔하거나
                <br>
                아래 버튼을 눌러 결제를 체험하세요.

            </p>

            <button id="payButton"
                    onclick="simulatePayment()">

                {{ price }}원 모의 결제하기

            </button>

        </div>

        <div id="successSection" hidden>

            <div class="success">
                ✅
            </div>

            <h2 style="color:#15803d">
                모의 결제 체험 완료
            </h2>

            <p>주문번호 #{{ order_id }}</p>

            <div class="price">
                {{ price }}원
            </div>

            <p class="description">
                주문 상태는 주문한 브라우저의
                <br>
                내 주문표에서 확인해주세요.
            </p>

        </div>

        <div class="notice">

            기말고사 프로젝트 시연용 화면입니다.

            <br>

            실제 카드 승인, 계좌이체 및 출금은
            발생하지 않습니다.

        </div>

        <a class="back" href="/">
            주문 화면으로 돌아가기
        </a>

    </div>

</div>

<script>

function simulatePayment() {

    const button = document.getElementById("payButton");

    button.disabled = true;

    button.textContent = "모의 결제 처리 중...";

    setTimeout(() => {

        document.getElementById(
            "paymentSection"
        ).hidden = true;

        document.getElementById(
            "successSection"
        ).hidden = false;

    }, 1200);
}

</script>

</body>
</html>
"""


# =====================================
# Flask QR 기능 등록
# =====================================

def register_qr_demo(app, fetch_one, is_order_owner):

    public_url = os.environ.get(
        "PUBLIC_BASE_URL",
        "http://16.178.84.201:8080"
    ).rstrip("/")

    # QR코드 생성
    def make_qr(url):

        qr = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_M,
            box_size=8,
            border=4
        )

        qr.add_data(url)
        qr.make(fit=True)

        image = qr.make_image(
            image_factory=SvgPathImage
        )

        buffer = io.BytesIO()

        image.save(buffer)

        return buffer.getvalue()

    # RDS 주문 조회
    def get_demo_order(order_id):

        return fetch_one("""
            SELECT
                o.id,
                o.total_price,
                o.status,
                o.cancelled_at,
                p.token_hash
            FROM orders o
            JOIN order_pickups p
                ON o.id = p.order_id
            WHERE o.id = %s
        """, (order_id,))

    # QR 인증용 서명
    def serializer(order):

        return URLSafeTimedSerializer(
            order["token_hash"],
            salt="foodtruck-payment-demo"
        )

    # QR에 포함할 주소 생성
    def create_demo_url(order):

        token = serializer(order).dumps({
            "id": order["id"]
        })

        return (
            f'{public_url}/api/demo-payment/'
            f'{order["id"]}/{token}'
        )

    # 결제 체험 화면 생성
    def render_demo(order, url):

        image = make_qr(url)

        encoded = base64.b64encode(
            image
        ).decode("ascii")

        return render_template_string(
            PAYMENT_HTML,
            order_id=order["id"],
            price=f'{order["total_price"]:,}',
            qr_image=encoded
        )

    # 주문 상태 확인
    def check_order(order):

        if not order:
            return Response(
                "주문을 찾을 수 없습니다.",
                status=404
            )

        if order["cancelled_at"] is not None:
            return Response(
                "취소된 주문입니다.",
                status=409
            )

        if order["status"] != "접수":
            return Response(
                "조리가 시작되어 결제 체험이 종료되었습니다.",
                status=409
            )

        return None

    # =====================================
    # QR코드 이미지 제공
    # =====================================

    @app.route("/api/orders/<int:order_id>/demo-qr.svg")
    def demo_qr_image(order_id):

        order = get_demo_order(order_id)

        if not order or not is_order_owner(order_id, order):

            return Response(
                "본인 주문만 확인할 수 있습니다.",
                status=403
            )

        error = check_order(order)

        if error is not None:
            return error

        url = create_demo_url(order)

        return Response(
            make_qr(url),
            mimetype="image/svg+xml",
            headers={
                "Cache-Control": "no-store"
            }
        )

    # =====================================
    # 휴대전화 모의 결제
    # =====================================

    @app.route("/api/orders/<int:order_id>/demo-payment")
    def open_demo_payment(order_id):

        order = get_demo_order(order_id)

        if not order or not is_order_owner(order_id, order):

            return Response(
                "본인 주문만 접근할 수 있습니다.",
                status=403
            )

        error = check_order(order)

        if error is not None:
            return error

        url = create_demo_url(order)

        return render_demo(order, url)

    # =====================================
    # QR 스캔 접속
    # =====================================

    @app.route("/api/demo-payment/<int:order_id>/<token>")
    def scan_demo_payment(order_id, token):

        order = get_demo_order(order_id)

        if not order:
            return Response(
                "주문을 찾을 수 없습니다.",
                status=404
            )

        try:

            data = serializer(order).loads(
                token,
                max_age=600
            )

        except SignatureExpired:

            return Response(
                "QR코드가 만료되었습니다.",
                status=410
            )

        except BadSignature:

            return Response(
                "유효하지 않은 QR코드입니다.",
                status=403
            )

        if data.get("id") != order_id:

            return Response(
                "잘못된 주문 정보입니다.",
                status=403
            )

        error = check_order(order)

        if error is not None:
            return error

        url = (
            f"{public_url}/api/demo-payment/"
            f"{order_id}/{token}"
        )

        return render_demo(order, url)