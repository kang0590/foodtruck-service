let menus = [];
let cart = {};

let currentOrderId = null;

let isSubmitting = false;
let isCancelling = false;

let storeOpen = false;
let storeReady = false;
let mobileFull = false;

let menuVersion = 0;
let orderVersion = 0;

const el = id => document.getElementById(id);


// =====================================
// 공통 기능
// =====================================

function formatPrice(price) {
    return Number(price).toLocaleString("ko-KR") + "원";
}

function escapeHTML(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
}


// =====================================
// 내 주문번호 저장
// =====================================

function getMyOrders() {
    try {
        const saved = JSON.parse(
            localStorage.getItem("myFoodOrders") || "[]"
        );

        if (!Array.isArray(saved)) return [];

        return saved.map(Number).filter(
            id => Number.isSafeInteger(id) && id > 0
        );

    } catch {
        return [];
    }
}

function saveMyOrder(id) {
    try {
        const orders = [
            Number(id),
            ...getMyOrders().filter(
                orderId => orderId !== Number(id)
            )
        ].slice(0, 10);

        localStorage.setItem(
            "myFoodOrders",
            JSON.stringify(orders)
        );

        localStorage.setItem(
            "lastOrderId",
            String(id)
        );

    } catch (error) {
        console.warn(error);
    }
}


// =====================================
// 내 주문표 바로가기
// =====================================

function renderMyOrders() {
    let box = el("myOrdersBox");

    if (!box) {
        box = document.createElement("div");
        box.id = "myOrdersBox";

        el("statusSection").prepend(box);
    }

    const orders = getMyOrders();

    if (!orders.length) {
        box.innerHTML = "";
        return;
    }

    box.innerHTML = `
        <div style="
            background:white;
            padding:20px;
            border-radius:20px;
            margin-bottom:20px;
            box-shadow:0 4px 18px rgba(0,0,0,0.05);
        ">

            <h3>🎫 내 주문표</h3>

            <p style="
                font-size:13px;
                color:#667085;
                margin:8px 0 15px;
            ">
                이 브라우저의 최근 주문번호입니다.
            </p>

            <div style="
                display:flex;
                flex-wrap:wrap;
                gap:8px;
            ">

                ${orders.map(id => `
                    <button
                        onclick="openMyOrder(${id})"
                        style="
                            background:#fff1e9;
                            color:#e94d12;
                            padding:12px 16px;
                            border-radius:12px;
                        ">
                        #${id} 주문표
                    </button>
                `).join("")}

            </div>

        </div>
    `;
}

function openMyOrder(id) {
    el("orderNumber").value = id;
    checkOrder();
}


// =====================================
// 메뉴 및 영업 상태 조회
// =====================================

async function loadMenus() {
    const version = ++menuVersion;

    try {
        const [menuResponse, storeResponse] =
            await Promise.all([
                fetch("/api/menus", {
                    cache: "no-store"
                }),
                fetch("/api/store", {
                    cache: "no-store"
                })
            ]);

        if (!menuResponse.ok || !storeResponse.ok) {
            throw new Error("조회 실패");
        }

        const newMenus = await menuResponse.json();
        const store = await storeResponse.json();

        if (version !== menuVersion) return;

        menus = newMenus;

        storeOpen = store.is_open;

        mobileFull = Boolean(store.mobile_full);

        updateMobileCapacity(store);

        storeReady = true;

        for (const id of Object.keys(cart)) {

            const menu = menus.find(
                m => m.id === Number(id)
            );

            if (!menu || menu.sold_out) {
                delete cart[id];
            }
        }

        updateStoreStatus();
        renderMenus();
        updateCart();

    } catch (error) {
        if (version !== menuVersion) return;

        storeReady = false;

        updateStoreStatus();
        renderMenus();
        updateCart();

        if (!menus.length) {
            el("menuList").innerHTML = `
                <p class="empty-message">
                    메뉴를 불러올 수 없습니다.
                </p>
            `;
        }
    }
}


// =====================================
// 영업 상태
// =====================================

function updateStoreStatus() {
    const banner =
        document.querySelector(".welcome-banner");

    if (!banner) return;

    if (!storeReady) {
        banner.classList.add("closed-banner");

        banner.innerHTML = `
            <h2>연결 확인 중</h2>
            <p>잠시만 기다려주세요.</p>
            <span class="banner-icon">📡</span>
        `;

    } else if (storeOpen) {
        banner.classList.remove("closed-banner");

        banner.innerHTML = `
            <h2>오늘도 맛있는 하루!</h2>
            <p>현재 영업 중입니다. 주문 현황을 확인해주세요.</p>
            <span class="banner-icon">🍔</span>
        `;

    } else {
        banner.classList.add("closed-banner");

        banner.innerHTML = `
            <h2>영업이 종료되었습니다.</h2>
            <p>기존 주문표와 주문 상태를 확인할 수 있습니다.</p>
            <span class="banner-icon">🌙</span>
        `;
    }
}


// =====================================
// 메뉴판
// =====================================

function renderMenus() {

    el("menuCount").textContent =
        `총 ${menus.length}개`;

    el("menuList").innerHTML =
        menus.map(menu => {

            const id = Number(menu.id);

            const quantity = cart[id] || 0;

            const unavailable =
                menu.sold_out ||
                !storeOpen ||
                !storeReady;

            return `
                <div class="menu-card ${
                    unavailable ? "sold-out" : ""
                }">

                    <div class="menu-icon">
                        ${escapeHTML(menu.emoji)}
                    </div>

                    <div class="menu-info">

                        <h3>${escapeHTML(menu.name)}</h3>

                        <p>${escapeHTML(menu.description)}</p>

                        <strong class="menu-price">
                            ${formatPrice(menu.price)}
                        </strong>

                    </div>

                    ${unavailable ? `
                        <span class="sold-out-label">
                            ${
                                !storeReady
                                    ? "확인 중"
                                    : !storeOpen
                                        ? "영업 종료"
                                        : "품절"
                            }
                        </span>
                    ` : `
                        <div class="quantity-control">

                            <button
                                onclick="changeQuantity(${id}, -1)"
                                ${quantity === 0 || isSubmitting
                                    ? "disabled" : ""}>
                                −
                            </button>

                            <span>${quantity}</span>

                            <button class="plus-btn"
                                onclick="changeQuantity(${id}, 1)"
                                ${isSubmitting ? "disabled" : ""}>
                                +
                            </button>

                        </div>
                    `}

                </div>
            `;
        }).join("");
}


// =====================================
// 수량 조절
// =====================================

function changeQuantity(id, change) {

    if (isSubmitting || !storeOpen || !storeReady) {
        return;
    }

    const menu = menus.find(m => m.id === id);

    if (!menu || menu.sold_out) {
        alert("판매할 수 없는 메뉴입니다.");
        return;
    }

    const quantity = (cart[id] || 0) + change;

    if (quantity > 99) {
        alert("최대 99개까지 주문할 수 있습니다.");
        return;
    }

    if (quantity <= 0) {
        delete cart[id];

    } else {
        cart[id] = quantity;
    }

    renderMenus();
    updateCart();
}


// =====================================
// 장바구니
// =====================================

function updateCart() {

    let total = 0;
    let count = 0;
    let html = "";

    menus.forEach(menu => {

        const quantity = cart[menu.id] || 0;

        if (quantity > 0 && !menu.sold_out) {

            const amount = quantity * menu.price;

            total += amount;
            count += quantity;

            html += `
                <div class="cart-item">
                    <span>
                        ${escapeHTML(menu.name)} × ${quantity}
                    </span>

                    <strong>
                        ${formatPrice(amount)}
                    </strong>
                </div>
            `;
        }
    });

    if (!count) {
        html = `
            <p class="empty-message">
                선택한 메뉴가 없습니다.
            </p>
        `;

    } else {
        html += `
            <div class="payment-guide">
                📱 주문 후 QR 결제 체험이 가능합니다.
                <br>
                조리 시작 전까지만 주문을 취소할 수 있습니다.
            </div>
        `;
    }

    el("cartList").innerHTML = html;

    el("totalPrice").textContent = formatPrice(total);

    el("footerPrice").textContent = formatPrice(total);

    el("cartCount").textContent = `총 ${count}개`;

    const button = el("orderBtn");

    if (storeReady && storeOpen && mobileFull) {

        button.disabled = true;
        button.textContent = "모바일 주문 마감";

        return;
    }


    button.disabled =
        !count ||
        isSubmitting ||
        !storeOpen ||
        !storeReady;

    button.textContent = isSubmitting
        ? "주문 접수 중..."
        : !storeReady
            ? "연결 확인 중"
            : !storeOpen
                ? "영업 종료"
                : "주문하기";
}


// =====================================
// 모바일 주문
// =====================================

async function submitOrder() {

    if (mobileFull) {
        alert("모바일 주문이 마감되었습니다. 잠시 후 다시 이용해주세요.");
        return;
    }


    if (isSubmitting || !storeOpen || !storeReady) {
        return;
    }

    const items = Object.entries(cart).map(
        ([id, quantity]) => ({
            menu_id: Number(id),
            quantity
        })
    );

    if (!items.length) {
        alert("메뉴를 선택해주세요.");
        return;
    }

    if (!confirm(
        `주문 금액 ${el("totalPrice").textContent}\n\n` +
        "시연용 QR 결제 체험이 가능합니다.\n" +
        "조리 시작 전까지만 취소 가능합니다.\n\n" +
        "주문하시겠습니까?"
    )) return;

    isSubmitting = true;

    updateCart();

    try {
        const response = await fetch("/api/orders", {
            method: "POST",
            credentials: "same-origin",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ items })
        });

        const data = await response.json();

        if (!response.ok) {
            alert(data.error || "주문에 실패했습니다.");
            await loadMenus();
            return;
        }

        currentOrderId = data.order_id;

        saveMyOrder(currentOrderId);

        el("newOrderNumber").textContent =
            "#" + currentOrderId;

        el("orderNumber").value = currentOrderId;

        let payment = el("modalPaymentInfo");

        if (!payment) {
            payment = document.createElement("div");

            payment.id = "modalPaymentInfo";
            payment.className = "payment-guide";

            el("newOrderNumber")
                .insertAdjacentElement("afterend", payment);
        }

        payment.innerHTML = `${createDemoPayment(currentOrderId)}
            <strong>주문 안내</strong>

            <p>주문 금액 ${formatPrice(data.total_price)}</p>

            <p>
                QR코드를 이용해 모의 결제를 체험해보세요.
            </p>

            <p>
                조리 완료 후 내 주문표에서 수령코드를 확인하세요.
            </p>

            <p>
                조리 시작 전에는 주문 취소가 가능합니다.
            </p>
        `;

        cart = {};

        renderMyOrders();

        el("orderModal").showModal();

    } catch (error) {
        console.error(error);

        alert(
            "주문 결과를 확인할 수 없습니다.\n" +
            "재주문 전에 운영자에게 확인해주세요."
        );

    } finally {
        isSubmitting = false;

        renderMenus();
        updateCart();
    }
}


// =====================================
// 손님 주문 취소
// =====================================

async function cancelMyOrder(orderId) {

    if (isCancelling) return;

    if (Number(orderId) !== currentOrderId) return;

    if (!confirm(
        `주문번호 #${orderId}\n\n` +
        "정말 주문을 취소하시겠습니까?\n" +
        "취소한 주문은 복구할 수 없습니다.\n\n" +
        "시연용 결제이므로 실제 환불은 발생하지 않습니다."
    )) return;

    isCancelling = true;

    const button = el("cancelMyOrderBtn");

    if (button) {
        button.disabled = true;
        button.textContent = "취소 처리 중...";
    }

    try {
        const response = await fetch(
            `/api/orders/${orderId}/cancel`,
            {
                method: "POST",
                credentials: "same-origin",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({})
            }
        );

        const result = await response.json();

        if (!response.ok) {
            alert(result.error || "주문 취소에 실패했습니다.");
            return;
        }

        alert(
            "주문이 취소되었습니다.\n" +
            "실제 결제 및 환불은 발생하지 않습니다."
        );

    } catch (error) {
        alert("취소 결과를 확인할 수 없습니다. 주문 상태를 확인해주세요.");

    } finally {
        isCancelling = false;

        if (currentOrderId === Number(orderId)) {
            await checkOrder();
        }
    }
}


// =====================================
// 화면 전환
// =====================================

function closeModal() {
    el("orderModal").close();
    showTab("status");
}

function showTab(tab) {
    const isMenu = tab === "menu";

    el("menuSection").hidden = !isMenu;
    el("statusSection").hidden = isMenu;
    el("orderFooter").hidden = !isMenu;

    el("menuTab").classList.toggle("active", isMenu);

    el("statusTab").classList.toggle("active", !isMenu);

    if (isMenu) {
        orderVersion++;
        loadMenus();

    } else {
        renderMyOrders();

        if (el("orderNumber").value) {
            checkOrder();
        }
    }

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });
}

function clearOrderDisplay() {
    el("orderResult").innerHTML = "";
    el("orderDetail").innerHTML = "";
    el("orderProgress").hidden = true;
}


// =====================================
// 주문번호 조회
// =====================================

async function checkOrder(auto = false) {

    const id = Number(el("orderNumber").value);

    if (!Number.isSafeInteger(id) || id <= 0) {

        if (!auto) {
            alert("올바른 주문번호를 입력해주세요.");
        }

        return;
    }

    const version = ++orderVersion;

    if (!auto || currentOrderId !== id) {
        clearOrderDisplay();
        el("orderResult").textContent = "조회 중...";
    }

    currentOrderId = id;

    try {
        const response = await fetch(
            `/api/orders/${id}`,
            {
                cache: "no-store",
                credentials: "same-origin"
            }
        );

        const order = await response.json();

        if (version !== orderVersion) return;
        if (currentOrderId !== id) return;

        if (!response.ok) {

            clearOrderDisplay();

            el("orderResult").textContent =
                order.error || "주문을 찾을 수 없습니다.";

            if (response.status === 404) {
                currentOrderId = null;
            }

            return;
        }

        renderOrderStatus(order);

    } catch (error) {

        if (version !== orderVersion) return;

        clearOrderDisplay();

        el("orderResult").textContent =
            "서버 연결을 확인해주세요.";
    }
}


// =====================================
// 주문 진행 상태 표시
// =====================================

function renderOrderStatus(order) {

    const id = Number(order.id);

    // 취소된 주문
    if (order.cancelled) {

        el("orderProgress").hidden = true;

        el("orderResult").innerHTML = `
            <strong>주문번호 #${id}</strong>

            <div style="
                margin-top:18px;
                padding:24px;
                background:#fff1f2;
                border:1px solid #fecaca;
                border-radius:18px;
                color:#b91c1c;
            ">

                <div style="font-size:42px">
                    ❌
                </div>

                <h2>주문 취소 완료</h2>

                <p>해당 주문은 취소되었습니다.</p>

            </div>
        `;

        if (order.is_owner) {

            el("orderDetail").innerHTML = `
                <h2>취소 내역</h2>

                <p class="order-time">
                    ${escapeHTML(order.cancelled_at)}
                </p>

                ${order.items.map(item => `
                    <div class="cart-item">
                        <span>
                            ${escapeHTML(item.name)}
                            × ${item.quantity}
                        </span>

                        <strong>
                            ${formatPrice(
                                item.unit_price * item.quantity
                            )}
                        </strong>
                    </div>
                `).join("")}

                <div class="cart-total">
                    <span>취소 금액</span>
                    <strong style="color:#dc2626">
                        ${formatPrice(order.total_price)}
                    </strong>
                </div>

                <div class="payment-guide">
                    이미 결제하신 경우 푸드트럭 운영자에게
                    직접 환불을 요청해주세요.
                </div>

                <button class="primary-btn full-btn"
                        onclick="showTab('menu')">
                    다시 주문하기
                </button>
            `;

        } else {
            el("orderDetail").innerHTML = "";
        }

        return;
    }

    // 정상 주문
    const messages = {
        "접수": "주문이 접수되었습니다.",
        "조리 중": "맛있는 음식을 준비하고 있습니다.",
        "완료": "조리가 완료되었습니다."
    };

    const steps = {
        "접수": 1,
        "조리 중": 2,
        "완료": 3
    };

    let message = messages[order.status] || "";

    if (order.is_owner && order.picked_up) {
        message = "음식 전달이 완료되었습니다.";

    } else if (
        order.is_owner &&
        order.status === "완료"
    ) {
        message = "수령표를 사장님께 보여주세요!";
    }

    el("orderResult").innerHTML = `
        <strong>주문번호 #${id}</strong>

        <h2>${escapeHTML(order.status)}</h2>

        <p>${escapeHTML(message)}</p>
    `;

    el("orderProgress").hidden = false;

    const stepNumber = steps[order.status];

    for (let i = 1; i <= 3; i++) {

        const step = el(`step${i}`);

        step.classList.remove("active", "completed");

        if (i < stepNumber || stepNumber === 3) {
            step.classList.add("completed");

        } else if (i === stepNumber) {
            step.classList.add("active");
        }
    }

    // 다른 사람의 주문
    if (!order.is_owner) {

        el("orderDetail").innerHTML = `
            <div style="
                text-align:center;
                background:#f8fafc;
                padding:24px;
                border-radius:16px;
            ">

                <div style="font-size:38px">
                    🔒
                </div>

                <h3>주문 상태 조회</h3>

                <p style="
                    font-size:14px;
                    color:#667085;
                    margin-top:12px;
                ">

                    주문 상세 정보, 주문 취소 및 음식 수령표는
                    주문한 브라우저에서만 확인할 수 있습니다.

                </p>

                <p style="
                    font-size:13px;
                    color:#667085;
                    margin-top:10px;
                ">

                    현장 주문은 사장님께 문의해주세요.

                </p>

            </div>
        `;

        return;
    }

    let html = "";

    // 수령 완료
    if (order.picked_up) {

        html += `
            <div style="
                padding:25px;
                border-radius:18px;
                background:#dcfce7;
                color:#15803d;
                text-align:center;
                margin-bottom:20px;
            ">

                <div style="font-size:48px">✅</div>

                <h2>음식 수령 완료</h2>

                <p>이용해 주셔서 감사합니다.</p>
                <p>맛있게 드세요!</p>

            </div>
        `;

    } else if (
        order.status === "완료" &&
        order.pickup_code
    ) {

        html += createPickupTicket(order);

    } else {

        html += `
            <div style="
                background:#fff7ed;
                border-radius:15px;
                padding:18px;
                margin-bottom:20px;
                text-align:center;
            ">

                <div style="font-size:32px">
                    ${order.status === "접수" ? "📝" : "🍳"}
                </div>

                <strong>
                    ${order.status === "접수"
                        ? "주문이 접수되었습니다."
                        : "맛있게 조리하고 있습니다."}
                </strong>

                <p style="
                    margin-top:8px;
                    color:#92400e;
                    font-size:13px;
                ">
                    조리가 완료되면 음식 수령표가 나타납니다.
                </p>

            </div>
        `;
    }

    // 주문 상세 표시
    html += `
        <h2>주문 상세</h2>

        <p class="order-time">
            ${escapeHTML(order.created_at)}
        </p>
    `;

    order.items.forEach(item => {

        html += `
            <div class="cart-item">

                <span>
                    ${escapeHTML(item.emoji)}
                    ${escapeHTML(item.name)}
                    × ${item.quantity}
                </span>

                <strong>
                    ${formatPrice(
                        item.unit_price * item.quantity
                    )}
                </strong>

            </div>
        `;
    });

    html += `
        <div class="cart-total">
            <span>총 주문 금액</span>
            <strong>${formatPrice(order.total_price)}</strong>
        </div>
    `;

    // 접수 상태에서만 주문 취소 버튼
    if (order.can_cancel) {
        html += createDemoPayment(order.id);

        html += `
            <div class="payment-guide">
                📱 시연용 QR 결제입니다. 실제 출금은 발생하지 않습니다.
            </div>

            <button id="cancelMyOrderBtn"
                    onclick="cancelMyOrder(${id})"
                    ${isCancelling ? "disabled" : ""}
                    style="
                        width:100%;
                        margin-top:20px;
                        padding:16px;
                        background:#fff1f2;
                        border:1px solid #fca5a5;
                        color:#dc2626;
                        border-radius:13px;
                        font-weight:800;
                        font-size:16px;
                    ">

                ${isCancelling ? "취소 처리 중..." : "주문 취소"}

            </button>

            <p style="
                margin-top:10px;
                color:#667085;
                text-align:center;
                font-size:12px;
            ">

                조리가 시작되기 전까지만 취소할 수 있습니다.

            </p>
        `;

    } else if (order.status === "조리 중") {

        html += `
            <div class="payment-guide">
                조리가 시작되어 주문 취소가 불가능합니다.
            </div>
        `;
    }

    el("orderDetail").innerHTML = html;
}


// =====================================
// 모바일 음식 수령표
// =====================================

function createPickupTicket(order) {

    return `
        <div style="
            overflow:hidden;
            text-align:center;
            border:2px solid #ff6b2c;
            border-radius:23px;
            background:white;
            margin-bottom:25px;
            box-shadow:0 7px 22px rgba(255,107,44,0.12);
        ">

            <div style="
                background:#ff6b2c;
                color:white;
                padding:18px;
                font-size:20px;
                font-weight:900;
            ">
                🎫 음식 수령용 주문표
            </div>

            <div style="padding:25px 18px">

                <div style="font-size:52px">
                    🛍️
                </div>

                <h2 style="color:#15803d">
                    음식이 준비되었습니다!
                </h2>

                <p style="
                    margin-top:22px;
                    color:#667085;
                ">
                    주문번호
                </p>

                <div style="
                    font-size:58px;
                    font-weight:900;
                    color:#172337;
                    line-height:1.3;
                ">
                    #${Number(order.id)}
                </div>

                <div style="
                    border-top:2px dashed #e5e7eb;
                    margin:22px 0;
                "></div>

                <p style="
                    color:#667085;
                    font-weight:700;
                ">
                    수령 확인코드
                </p>

                <div style="
                    font-size:clamp(24px,8vw,36px);
                    letter-spacing:5px;
                    font-weight:900;
                    background:#fff1e9;
                    color:#e94d12;
                    border-radius:15px;
                    padding:15px 5px;
                    margin-top:10px;
                    font-variant-numeric:tabular-nums;
                ">
                    ${escapeHTML(order.pickup_code)}
                </div>

                <p style="
                    margin-top:22px;
                    font-weight:800;
                    color:#172337;
                ">
                    이 화면을 사장님께 보여주세요.
                </p>

                <p style="
                    font-size:12px;
                    color:#667085;
                    margin-top:8px;
                ">
                    수령 확인코드를 다른 사람에게 공유하지 마세요.
                </p>

            </div>

            <div style="
                background:#f8fafc;
                padding:12px;
                color:#667085;
                font-size:12px;
                font-weight:700;
            ">
                🚚 FOOD TRUCK · MOBILE TICKET
            </div>

        </div>
    `;
}


// =====================================
// 초기 실행
// =====================================

document.addEventListener("DOMContentLoaded", () => {

    loadMenus();

    renderMyOrders();

    el("statusTab").textContent = "🎫 내 주문표 · 조회";

    try {
        const lastOrderId =
            localStorage.getItem("lastOrderId");

        if (lastOrderId) {
            el("orderNumber").value = lastOrderId;
        }

    } catch (error) {
        console.warn(error);
    }

    el("orderNumber").addEventListener(
        "keydown",
        event => {

            if (event.key === "Enter") {
                checkOrder();
            }
        }
    );

    el("orderNumber").addEventListener(
        "input",
        () => {

            currentOrderId = null;
            orderVersion++;

            clearOrderDisplay();
        }
    );

    setInterval(() => {

        if (document.hidden) return;

        if (!el("menuSection").hidden) {
            loadMenus();
        }

        if (
            !el("statusSection").hidden &&
            currentOrderId &&
            !isCancelling
        ) {
            checkOrder(true);
        }

    }, 5000);

    document.addEventListener(
        "visibilitychange",
        () => {

            if (document.hidden) return;

            if (!el("menuSection").hidden) {
                loadMenus();
            }

            if (
                !el("statusSection").hidden &&
                currentOrderId
            ) {
                checkOrder(true);
            }
        }
    );
});

// 시연용 QR 결제 안내
function createDemoPayment(orderId) {

    const id = Number(orderId);

    return `
        <div style="
            background:#fff7ed;
            padding:18px;
            border:1px solid #fed7aa;
            border-radius:18px;
            text-align:center;
            margin-top:15px;
        ">

            <div style="
                display:inline-block;
                background:#ffedd5;
                color:#9a3412;
                padding:6px 13px;
                border-radius:20px;
                font-size:12px;
                font-weight:800;
            ">
                시연 전용 · 실제 결제 없음
            </div>

            <h3 style="
                margin:15px 0;
                color:#172337;
            ">
                QR 결제 체험
            </h3>

            <img
                src="/api/orders/${id}/demo-qr.svg"
                alt="시연용 QR코드"
                style="
                    width:190px;
                    max-width:100%;
                    background:white;
                    padding:8px;
                    border-radius:14px;
                ">

            <p style="
                font-size:13px;
                color:#667085;
                margin:12px 0;
            ">
                QR코드를 스캔하거나 아래 버튼을 눌러주세요.
            </p>

            <a href="/api/orders/${id}/demo-payment"
               target="_blank"
               rel="noopener"
               style="
                    display:block;
                    padding:15px;
                    border-radius:12px;
                    background:#f45b1a;
                    color:white;
                    font-weight:800;
                    text-decoration:none;
               ">

                📱 모의 결제 화면 열기

            </a>

            <p style="
                font-size:12px;
                color:#9a3412;
                margin-top:12px;
            ">
                실제 결제 및 출금은 발생하지 않습니다.
            </p>

        </div>
    `;
}


// =====================================
// 모바일 주문 10건 제한 안내
// =====================================

function updateMobileCapacity(store) {

    let box = document.getElementById("mobileCapacity");

    if (!box) {

        box = document.createElement("div");

        box.id = "mobileCapacity";

        document.querySelector(".welcome-banner")
            .insertAdjacentElement("afterend", box);
    }

    if (!store.is_open) {
        box.hidden = true;
        return;
    }

    box.hidden = false;

    const count = Number(store.mobile_count);
    const limit = Number(store.mobile_limit);
    const remaining = Number(store.mobile_remaining);

    const percent = Math.min(100, count / limit * 100);

    const color = store.mobile_full
        ? "#dc2626"
        : count >= 7
            ? "#ea580c"
            : "#15803d";

    box.innerHTML = `
        <div style="
            background:white;
            padding:20px;
            border-radius:18px;
            margin-bottom:20px;
            border:1px solid #e5e7eb;
            box-shadow:0 4px 16px rgba(0,0,0,0.05);
        ">

            <div style="
                display:flex;
                justify-content:space-between;
                align-items:center;
                gap:10px;
            ">

                <strong>
                    ${store.mobile_full
                        ? "🔴 모바일 주문 일시 마감"
                        : "📱 모바일 주문 현황"}
                </strong>

                <strong style="color:${color}">
                    ${count} / ${limit}건
                </strong>

            </div>

            <div style="
                background:#edf0f4;
                height:12px;
                border-radius:10px;
                overflow:hidden;
                margin:15px 0;
            ">

                <div style="
                    background:${color};
                    height:100%;
                    width:${percent}%;
                    border-radius:10px;
                "></div>

            </div>

            <p style="
                color:${color};
                font-size:14px;
                font-weight:700;
            ">

                ${store.mobile_full
                    ? "주문이 많아 잠시 주문을 받을 수 없습니다."
                    : `현재 ${remaining}건 추가 주문 가능`}

            </p>

            <p style="
                color:#667085;
                margin-top:6px;
                font-size:12px;
            ">

                ${store.mobile_full
                    ? "조리가 완료되면 자동으로 주문이 재개됩니다."
                    : "원활한 조리를 위해 모바일 주문은 최대 10건까지 받습니다."}

            </p>

        </div>
    `;
}
