<script>
  import useTranslate from "./useTranslate"
  import { onMount } from "svelte"

  let { item, region, cheapestImg = "", isCheapest = false, isCheaper = false, cheaperText = "", onopen } = $props()

  const priceFormat = (price) => (new Intl.NumberFormat([region, "us"])).format(+price)

  let cbImg = $state("#")
  let thumbFailed = $state(false)

  // 鍵盤操作：卡片本身是連結，Enter 開啟
  function onkeydown(e) {
    if (e.key === "Enter") {
      e.preventDefault()
      onopen?.(item)
    }
  }

  onMount(async () => {
    const { img } = await useTranslate()
    cbImg = img.bigicon
  })
</script>

<div class="item" role="link" tabindex="0" onclick={() => onopen?.(item)} {onkeydown}>
  <div class="pop">
    {#if isCheapest}
      <img src={cheapestImg} class="cheapest" alt="">
    {/if}

    <div class="hover-show">
      <div class="product-img">
        <img src={item.image} alt="">
      </div>
    </div>

    {#if item.cashback}
      <div class="hover-show" style="margin-bottom: 3px">
        <div class="cashback-wrap">
          <img width="12" src={cbImg} alt="">
          <span>{item.cashback.rate_desc}</span>
        </div>
      </div>
    {/if}

    <div class="title-row">
      <!-- 小縮圖：不用 hover 就看得到商品長什麼樣子。高度等於兩行標題，面板不會變高。
           hover 時上面會出現大圖，這張就收起來（hover-hide）。圖片載不到就隱藏，不留破圖 -->
      {#if item.image && !thumbFailed}
        <img src={item.image} class="thumb hover-hide" alt="" onerror={() => thumbFailed = true}>
      {/if}
      <div class="product-title line-clamp-2">
        {item.title}
      </div>
    </div>

    <div class="price-wrap" style="margin-top: 5px; margin-bottom: 6px">
      <div class="currency">{item.symbol}</div>
      <div class="line-clamp-1">{priceFormat(item.price)}</div>
      <!-- 比目前商品便宜（只比價格，不管是不是同款）。已經貼「最低價」圖示的那一筆不重複標 -->
      {#if isCheaper && !isCheapest && cheaperText}
        <span class="cheaper-tag">{cheaperText}</span>
      {/if}
    </div>

    <div class="bottom">
      <div class="store">
        <img src={item.store.image} class="store-img" alt="">
        <span class="store-name line-clamp-1">
          {item.store.name}
        </span>
      </div>
    </div>
  </div>
</div>
